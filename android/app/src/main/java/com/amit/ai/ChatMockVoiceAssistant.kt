package com.amit.ai

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import androidx.core.content.ContextCompat
import java.io.IOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject

/**
 * Low-latency "Live Voice Mode" against a local ChatMock (OpenAI-compatible) proxy.
 *
 *   mic -> SpeechRecognizer (hi-IN) -> POST /v1/chat/completions (stream=true)
 *       -> SSE tokens -> sentence buffer -> TextToSpeech QUEUE_ADD (hi-IN)
 *
 * Speech starts as soon as the first sentence is complete, not when the whole
 * reply has arrived.
 *
 * Threading: every public method may be called from any thread (it hops to the
 * main thread itself) and every [Listener] callback runs on the main thread.
 * Network work runs on Dispatchers.IO.
 *
 * Stale-event safety: each request/turn owns a generation number. Barge-in,
 * stop() and release() bump it, so late SSE tokens or late TTS callbacks from
 * an abandoned turn are dropped instead of corrupting the new one.
 */
class ChatMockVoiceAssistant(
    context: Context,
    private val listener: Listener,
    private val config: Config = Config(),
) {

  enum class State { IDLE, LISTENING, THINKING, SPEAKING, ERROR }

  data class Config(
      val endpoint: String = "http://127.0.0.1:8000/v1/chat/completions",
      val apiKey: String = "dummy-key",
      val model: String = "gpt-6-luna",
      val systemPrompt: String =
          "You are a voice assistant. Reply concisely, in at most two or three short " +
              "sentences, in natural conversational Hindi/Hinglish, matching the user's " +
              "style. No markdown, no lists, no emojis. Write plain sentences meant to be " +
              "spoken aloud.",
      val recognitionLocale: String = "hi-IN",
      val ttsLocale: Locale = Locale("hi", "IN"),
      /** Max past messages (user+assistant) sent with each request. */
      val maxHistoryMessages: Int = 12,
      val connectTimeoutSec: Long = 5,
      /** Max silence between SSE bytes before the request is treated as dead. */
      val readTimeoutSec: Long = 60,
  )

  interface Listener {
    fun onState(state: State)
    /** Live partial transcript while the user is still speaking. */
    fun onPartialUserText(text: String) {}
    /** Final transcript; it is about to be sent to the model. */
    fun onUserText(text: String)
    /** A streamed piece of the assistant reply (append it to the current bubble). */
    fun onAssistantDelta(delta: String)
    /** The reply stream ended (the full reply text is [fullText]). Speech may still be playing. */
    fun onAssistantDone(fullText: String)
    /** Fatal for this turn; state is already ERROR. */
    fun onError(message: String)
    /** Non-fatal notice (e.g. Hindi TTS voice data missing). */
    fun onWarning(message: String) {}
  }

  private val appContext = context.applicationContext
  private val main = Handler(Looper.getMainLooper())
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
  private val http: OkHttpClient =
      OkHttpClient.Builder()
          .connectTimeout(config.connectTimeoutSec, TimeUnit.SECONDS)
          .readTimeout(config.readTimeoutSec, TimeUnit.SECONDS)
          .retryOnConnectionFailure(false)
          .build()

  // ---- main-thread-only state ------------------------------------------------------------

  var state: State = State.IDLE
    private set

  /** Hands-free: after the last spoken chunk finishes, listen again automatically. */
  @Volatile var continuousMode: Boolean = false

  private var released = false
  private var generation = 0L

  private var recognizer: SpeechRecognizer? = null
  private var recognizerGen = 0L
  private var silentRetries = 0

  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var ttsWarned = false
  private val preInitSpeech = ArrayList<Pair<Long, String>>()
  private var utteranceCounter = 0
  private var pendingUtterances = 0
  private var streamFinished = false

  private var streamJob: Job? = null
  @Volatile private var activeCall: Call? = null

  private val history = ArrayList<Pair<String, String>>() // role to content
  private val sentenceBuffer = StringBuilder()
  private val replyText = StringBuilder()

  private val restartListening = Runnable { startListeningInternal() }

  init {
    initTts()
  }

  // ---- public API ------------------------------------------------------------------------

  /**
   * The mic button. Behaviour by state:
   *  - SPEAKING / THINKING: barge-in. Stop speech, cancel the request, listen again.
   *  - LISTENING: finish listening now (the recognizer then delivers its result).
   *  - IDLE / ERROR: start listening.
   */
  fun onMicTapped() = onMain {
    when (state) {
      State.SPEAKING,
      State.THINKING -> {
        abortTurn()
        startListeningInternal()
      }
      State.LISTENING -> recognizer?.stopListening()
      State.IDLE,
      State.ERROR -> startListeningInternal()
    }
  }

  /** Stop everything (speech, request, mic) and go idle. */
  fun stop() = onMain {
    abortTurn()
    cancelRecognizer()
    setState(State.IDLE)
  }

  /** Free every resource. The instance is unusable afterwards. */
  fun release() = onMain {
    if (released) return@onMain
    released = true
    main.removeCallbacks(restartListening)
    abortTurn()
    cancelRecognizer()
    try {
      tts?.shutdown()
    } catch (_: Throwable) {}
    tts = null
    ttsReady = false
    scope.cancel()
    http.dispatcher.executorService.shutdown()
    http.connectionPool.evictAll()
    MicGate.sttActive = false
    state = State.IDLE
  }

  /** Forget the conversation context (the "new chat" button). */
  fun clearHistory() = onMain { history.clear() }

  // ---- state helpers ---------------------------------------------------------------------

  private inline fun onMain(crossinline block: () -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) block() else main.post { block() }
  }

  private fun setState(s: State) {
    if (released || state == s) return
    state = s
    listener.onState(s)
  }

  private fun fail(message: String) {
    main.removeCallbacks(restartListening)
    MicGate.sttActive = false
    setState(State.ERROR)
    listener.onError(message)
  }

  // ---- speech recognition ----------------------------------------------------------------

  private fun startListeningInternal() {
    if (released) return
    main.removeCallbacks(restartListening)

    if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.RECORD_AUDIO) !=
        PackageManager.PERMISSION_GRANTED) {
      fail("Microphone permission nahi mili (RECORD_AUDIO).")
      return
    }
    if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
      fail("Is device par speech recognition service available nahi hai.")
      return
    }

    // Make sure the previous turn is fully quiet so the mic does not hear our own TTS.
    abortTurn()
    cancelRecognizer()

    val myGen = ++recognizerGen
    val sr =
        try {
          SpeechRecognizer.createSpeechRecognizer(appContext)
        } catch (t: Throwable) {
          fail("SpeechRecognizer start nahi hua: ${t.message}")
          return
        }
    recognizer = sr
    sr.setRecognitionListener(
        object : RecognitionListener {
          private fun current() = !released && myGen == recognizerGen

          override fun onReadyForSpeech(params: Bundle?) {
            if (current()) setState(State.LISTENING)
          }

          override fun onBeginningOfSpeech() {}
          override fun onRmsChanged(rmsdB: Float) {}
          override fun onBufferReceived(buffer: ByteArray?) {}
          override fun onEvent(eventType: Int, params: Bundle?) {}

          override fun onEndOfSpeech() {
            // Recognizer has the audio and is working out the text.
            if (current() && state == State.LISTENING) setState(State.THINKING)
          }

          override fun onPartialResults(partialResults: Bundle?) {
            if (!current()) return
            val t = firstResult(partialResults)
            if (t.isNotBlank()) listener.onPartialUserText(t)
          }

          override fun onResults(results: Bundle?) {
            if (!current()) return
            MicGate.sttActive = false
            val text = firstResult(results).trim()
            if (text.isEmpty()) {
              handleNoSpeech()
              return
            }
            silentRetries = 0
            listener.onUserText(text)
            sendToModel(text)
          }

          override fun onError(error: Int) {
            if (!current()) return
            MicGate.sttActive = false
            when (error) {
              SpeechRecognizer.ERROR_NO_MATCH,
              SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> handleNoSpeech()
              SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> {
                cancelRecognizer()
                fail("Recognizer busy hai. Mic dobara tap karein.")
              }
              SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                  fail("Microphone permission nahi mili.")
              SpeechRecognizer.ERROR_NETWORK,
              SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                  fail("Speech recognition ko network chahiye (Google service). Connection check karein.")
              SpeechRecognizer.ERROR_AUDIO -> fail("Audio record error. Mic kisi aur app ke paas ho sakta hai.")
              else -> fail("Speech recognition error ($error).")
            }
          }
        })

    val intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
          putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
          putExtra(RecognizerIntent.EXTRA_LANGUAGE, config.recognitionLocale)
          putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, config.recognitionLocale)
          putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
          putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
          putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appContext.packageName)
          // Best-effort hint: finish soon after the user stops talking (engine may ignore it).
          putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
        }

    MicGate.sttActive = true // tell the wake-word service to let go of the mic
    try {
      sr.startListening(intent)
      setState(State.LISTENING)
    } catch (t: Throwable) {
      MicGate.sttActive = false
      fail("Listening start nahi hui: ${t.message}")
    }
  }

  /** No speech / no match. In hands-free mode try again a few times, then settle to idle. */
  private fun handleNoSpeech() {
    cancelRecognizer()
    if (continuousMode && silentRetries < MAX_SILENT_RETRIES) {
      silentRetries++
      setState(State.IDLE)
      main.postDelayed(restartListening, RESTART_DELAY_MS)
    } else {
      silentRetries = 0
      setState(State.IDLE)
    }
  }

  private fun cancelRecognizer() {
    recognizerGen++ // invalidates callbacks of the old recognizer
    MicGate.sttActive = false
    val sr = recognizer ?: return
    recognizer = null
    try {
      sr.setRecognitionListener(null)
      sr.cancel()
      sr.destroy()
    } catch (_: Throwable) {}
  }

  private fun firstResult(b: Bundle?): String =
      b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()

  // ---- model request (SSE) ---------------------------------------------------------------

  private fun sendToModel(userText: String) {
    val myGen = ++generation
    sentenceBuffer.setLength(0)
    replyText.setLength(0)
    streamFinished = false
    pendingUtterances = 0
    setState(State.THINKING)

    val body = buildRequestBody(userText)
    history.add("user" to userText)
    trimHistory()

    streamJob =
        scope.launch {
          try {
            withContext(Dispatchers.IO) { streamCompletion(myGen, body) }
          } catch (e: kotlinx.coroutines.CancellationException) {
            throw e
          } catch (t: Throwable) {
            if (myGen == generation && !released) {
              // Drop the unanswered user message so the history stays consistent.
              if (history.lastOrNull()?.first == "user") history.removeAt(history.lastIndex)
              abortSpeechOnly()
              fail(describeError(t))
            }
          }
        }
  }

  private fun buildRequestBody(userText: String): String {
    val msgs = JSONArray()
    msgs.put(JSONObject().put("role", "system").put("content", config.systemPrompt))
    for ((role, content) in history) msgs.put(JSONObject().put("role", role).put("content", content))
    msgs.put(JSONObject().put("role", "user").put("content", userText))
    return JSONObject()
        .put("model", config.model)
        .put("stream", true)
        .put("messages", msgs)
        .toString()
  }

  /** Runs on Dispatchers.IO. Posts everything else to main with a generation guard. */
  private suspend fun streamCompletion(myGen: Long, body: String) {
    val request =
        Request.Builder()
            .url(config.endpoint)
            .header("Authorization", "Bearer ${config.apiKey}")
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()

    val call = http.newCall(request)
    activeCall = call
    try {
      call.execute().use { response ->
        if (!response.isSuccessful) {
          val snippet = response.body?.string().orEmpty().take(300)
          throw HttpStatusException(response.code, snippet)
        }
        val source = response.body?.source() ?: throw IOException("Empty response body")
        var sawData = false

        while (true) {
          currentCoroutineContext().ensureActive()
          val line = source.readUtf8Line() ?: break
          if (line.isEmpty() || line.startsWith(":")) continue // blank separator / SSE comment
          if (!line.startsWith("data:")) continue
          val payload = line.removePrefix("data:").trim()
          if (payload == "[DONE]") break
          sawData = true
          val delta = extractDelta(payload)
          if (delta.isNotEmpty()) postIfCurrent(myGen) { onToken(delta) }
        }

        if (!sawData) throw IOException("Server ne koi stream data nahi bheja.")
      }
    } finally {
      if (activeCall === call) activeCall = null
    }
    postIfCurrent(myGen) { onStreamEnded() }
  }

  /** choices[0].delta.content (streaming) or choices[0].message.content (non-stream fallback). */
  private fun extractDelta(json: String): String =
      try {
        val c = JSONObject(json).optJSONArray("choices")?.optJSONObject(0)
        // optString() turns JSON null into the text "null", so test isNull first.
        fun text(o: JSONObject?): String =
            if (o == null || o.isNull("content")) "" else o.optString("content", "")
        text(c?.optJSONObject("delta")).ifEmpty { text(c?.optJSONObject("message")) }
      } catch (_: Exception) {
        "" // keep-alive or malformed chunk: skip it, never kill the stream
      }

  private inline fun postIfCurrent(myGen: Long, crossinline block: () -> Unit) {
    main.post { if (!released && myGen == generation) block() }
  }

  private fun onToken(delta: String) {
    replyText.append(delta)
    sentenceBuffer.append(delta)
    listener.onAssistantDelta(delta)
    drainSentences(flushAll = false)
  }

  private fun onStreamEnded() {
    drainSentences(flushAll = true)
    streamFinished = true
    val full = replyText.toString().trim()
    if (full.isNotEmpty()) history.add("assistant" to full)
    trimHistory()
    listener.onAssistantDone(full)
    maybeFinishSpeaking()
  }

  private fun trimHistory() {
    while (history.size > config.maxHistoryMessages) history.removeAt(0)
  }

  // ---- sentence splitting ----------------------------------------------------------------

  /**
   * Pulls completed sentences out of [sentenceBuffer] and speaks them.
   * Delimiters: . ? ! । and newline. A '.' only counts when followed by whitespace
   * (so "3.5" and "a.m" survive); a trailing '.' waits for the next token to decide.
   */
  private fun drainSentences(flushAll: Boolean) {
    while (true) {
      val end = findBoundary(sentenceBuffer, flushAll)
      if (end < 0) break
      val sentence = sentenceBuffer.substring(0, end + 1)
      sentenceBuffer.delete(0, end + 1)
      speakChunk(sentence)
    }
    if (flushAll) {
      if (sentenceBuffer.isNotBlank()) speakChunk(sentenceBuffer.toString())
      sentenceBuffer.setLength(0)
    }
  }

  private fun findBoundary(buf: CharSequence, flushAll: Boolean): Int {
    for (i in buf.indices) {
      when (buf[i]) {
        '?', '!', '।', '\n' -> return i
        '.' -> {
          if (i + 1 < buf.length) {
            if (buf[i + 1].isWhitespace()) return i
          } else if (flushAll) {
            return i
          } else {
            return -1 // trailing '.': wait for the next token
          }
        }
      }
    }
    return -1
  }

  // ---- text to speech --------------------------------------------------------------------

  private fun initTts() {
    tts =
        TextToSpeech(appContext) { status ->
          main.post {
            if (released) return@post
            val engine = tts
            if (status != TextToSpeech.SUCCESS || engine == null) {
              listener.onWarning("Text-to-speech engine start nahi hua.")
              return@post
            }
            val r = engine.setLanguage(config.ttsLocale)
            if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
              if (!ttsWarned) {
                ttsWarned = true
                listener.onWarning(
                    "Hindi (hi-IN) TTS voice install nahi hai. Settings > Text-to-speech mein Hindi voice data download karein.")
              }
            }
            engine.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build())
            engine.setOnUtteranceProgressListener(
                object : UtteranceProgressListener() {
                  override fun onStart(utteranceId: String?) {}

                  override fun onDone(utteranceId: String?) = utteranceEnded(utteranceId)

                  @Deprecated("Deprecated in Java")
                  override fun onError(utteranceId: String?) = utteranceEnded(utteranceId)

                  override fun onStop(utteranceId: String?, interrupted: Boolean) =
                      utteranceEnded(utteranceId)
                })
            ttsReady = true
            // Sentences that arrived before the engine was ready.
            val queued = ArrayList(preInitSpeech)
            preInitSpeech.clear()
            for ((g, text) in queued) if (g == generation) enqueueSpeech(text)
          }
        }
  }

  private fun speakChunk(raw: String) {
    val text = cleanForSpeech(raw)
    if (text.none { it.isLetterOrDigit() }) return // lone punctuation: nothing to say
    if (!ttsReady) {
      preInitSpeech.add(generation to text)
      return
    }
    enqueueSpeech(text)
  }

  private fun enqueueSpeech(text: String) {
    val engine = tts ?: return
    val id = "g$generation-${utteranceCounter++}"
    pendingUtterances++
    if (state != State.SPEAKING) setState(State.SPEAKING)
    val result = engine.speak(text, TextToSpeech.QUEUE_ADD, null, id)
    if (result != TextToSpeech.SUCCESS) {
      pendingUtterances--
      maybeFinishSpeaking()
    }
  }

  private fun utteranceEnded(utteranceId: String?) {
    val id = utteranceId ?: return
    main.post {
      // Ignore callbacks that belong to an abandoned turn.
      if (released || !id.startsWith("g$generation-")) return@post
      if (pendingUtterances > 0) pendingUtterances--
      maybeFinishSpeaking()
    }
  }

  /** Called whenever the stream ends or an utterance finishes. */
  private fun maybeFinishSpeaking() {
    if (!streamFinished || pendingUtterances > 0 || preInitSpeech.isNotEmpty()) return
    if (state == State.ERROR) return
    setState(State.IDLE)
    if (continuousMode && !released) {
      // Small gap so the tail of our own voice is not picked up as the next question.
      main.postDelayed(restartListening, RESTART_DELAY_MS)
    }
  }

  /** Strip markdown / emoji that TTS would read aloud as symbols. */
  private fun cleanForSpeech(s: String): String =
      s.replace(MARKDOWN_CHARS, "").replace(EMOJI_CHARS, "").replace(WHITESPACE_RUN, " ").trim()

  // ---- aborting a turn -------------------------------------------------------------------

  /** Stop speech and the HTTP stream and invalidate their late callbacks. Keeps recognizer alone. */
  private fun abortTurn() {
    main.removeCallbacks(restartListening)
    val partial = replyText.toString().trim()
    val wasStreaming = streamJob?.isActive == true
    generation++ // drops pending SSE tokens and TTS callbacks of the old turn
    streamJob?.cancel()
    streamJob = null
    activeCall?.cancel()
    activeCall = null
    // Keep what the user already heard so the model's next turn has the right context.
    if (wasStreaming && partial.isNotEmpty() && history.lastOrNull()?.first == "user") {
      history.add("assistant" to partial)
      trimHistory()
    }
    abortSpeechOnly()
    sentenceBuffer.setLength(0)
    replyText.setLength(0)
    streamFinished = true
  }

  private fun abortSpeechOnly() {
    preInitSpeech.clear()
    pendingUtterances = 0
    try {
      tts?.stop() // interrupts the current utterance and clears the QUEUE_ADD backlog
    } catch (_: Throwable) {}
  }

  // ---- errors ----------------------------------------------------------------------------

  private class HttpStatusException(val code: Int, val bodySnippet: String) : IOException()

  private fun describeError(t: Throwable): String =
      when (t) {
        is ConnectException ->
            "ChatMock server se connect nahi ho paya. Kya Termux mein server chal raha hai (127.0.0.1:8000)?"
        is UnknownHostException -> "Server address resolve nahi hua. Endpoint URL check karein."
        is SocketTimeoutException ->
            "ChatMock server ne time par jawab nahi diya. Termux server aur network check karein."
        is HttpStatusException ->
            when (t.code) {
              401,
              403 -> "Server ne API key reject ki (HTTP ${t.code})."
              404 -> "Endpoint nahi mila (HTTP 404). URL aur model '${config.model}' check karein."
              429 -> "Rate limit lag gayi (HTTP 429). Thodi der baad try karein."
              else -> "Server error HTTP ${t.code}: ${t.bodySnippet}"
            }
        is IOException -> "Network error: ${t.message ?: t.javaClass.simpleName}"
        else -> "Unexpected error: ${t.message ?: t.javaClass.simpleName}"
      }

  private companion object {
    const val RESTART_DELAY_MS = 350L
    const val MAX_SILENT_RETRIES = 3
    val MARKDOWN_CHARS = Regex("[*_#`~>|\\[\\]{}]")
    val EMOJI_CHARS = Regex("[\\p{So}\\p{Cs}\\u200d\\ufe0f]")
    val WHITESPACE_RUN = Regex("\\s+")
  }
}
