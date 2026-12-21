package com.amit.ai

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.SystemClock
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.k2fsa.sherpa.onnx.EndpointConfig
import com.k2fsa.sherpa.onnx.EndpointRule
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineNeMoCtcModelConfig
import com.k2fsa.sherpa.onnx.OnlineRecognizer
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig
import com.k2fsa.sherpa.onnx.OnlineStream
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig
import com.k2fsa.sherpa.onnx.OnlineZipformer2CtcModelConfig

/**
 * Offline, streaming speech-to-text (sherpa-onnx OnlineRecognizer).
 *
 * Why: Google's SpeechRecognizer stops after every sentence, so the app has to
 * restart it and a few words fall into the gap. This engine reads the
 * microphone as one continuous stream: words show up while they are being said
 * and the model itself decides where a sentence ends. No network is needed.
 *
 * It speaks the same JS contract as the phone recogniser and the Voice Server:
 *   AmitVoiceResult {text, final, sherpa:true}  then  AmitVoiceEnd
 * so the rest of the app does not know which engine heard the user.
 * If the model cannot be loaded, JS gets AmitVoiceSherpaFail and listens with
 * the phone recogniser instead.
 *
 * The model is an English streaming model. Hindi spoken in Roman letters
 * ("kya haal hai") comes out as the closest English-sounding words; the
 * language rule tells the chat model to read such text phonetically.
 */
class SherpaAsrModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "AmitSherpaAsr"

  @Volatile private var session = 0
  @Volatile private var stopRequested = false

  private val loadLock = Any()
  private var recognizer: OnlineRecognizer? = null
  @Volatile private var loadError: String? = null

  /* ------------------------------ model ------------------------------ */

  private fun assetFiles(): List<String> =
      try { ctx.assets.list(ASSET_DIR)?.toList() ?: emptyList() } catch (_: Exception) { emptyList() }

  /** Picks one .onnx file by name prefix; int8 where the model ships both. */
  private fun pick(files: List<String>, prefix: String, preferInt8: Boolean): String {
    val all = files.filter { it.endsWith(".onnx") }
    val named = all.filter { it.startsWith(prefix) }.ifEmpty { if (all.size == 1) all else emptyList() }
    val chosen = (if (preferInt8) named.firstOrNull { it.contains("int8") } else named.firstOrNull { !it.contains("int8") })
        ?: named.firstOrNull()
        ?: throw IllegalStateException("ASR model file '$prefix*.onnx' is missing in assets/$ASSET_DIR")
    return "$ASSET_DIR/$chosen"
  }

  private fun buildConfig(): OnlineRecognizerConfig {
    val files = assetFiles()
    check("tokens.txt" in files) { "ASR model is not installed (run scripts/fetch-tts.sh)" }
    val kind = try {
      ctx.assets.open("$ASSET_DIR/kind.txt").bufferedReader().use { it.readText().trim() }
    } catch (_: Exception) {
      "transducer"
    }
    val tokens = "$ASSET_DIR/tokens.txt"
    val model = when (kind) {
      "zipformer2ctc" -> OnlineModelConfig(
          zipformer2Ctc = OnlineZipformer2CtcModelConfig(model = pick(files, "model", true)),
          tokens = tokens, numThreads = THREADS, provider = "cpu")
      "nemoctc" -> OnlineModelConfig(
          neMoCtc = OnlineNeMoCtcModelConfig(model = pick(files, "model", true)),
          tokens = tokens, numThreads = THREADS, provider = "cpu")
      else -> OnlineModelConfig(
          transducer = OnlineTransducerModelConfig(
              encoder = pick(files, "encoder", true),
              decoder = pick(files, "decoder", false),
              joiner = pick(files, "joiner", true)),
          tokens = tokens, numThreads = THREADS, provider = "cpu")
    }
    // A sentence ends after 0.8 s of quiet once something was said, 2.4 s of
    // quiet before anything was said (then the empty window is just reset),
    // or after 25 s of speech.
    val endpoint = EndpointConfig(
        EndpointRule(false, 2.4f, 0.0f),
        EndpointRule(true, 0.8f, 0.0f),
        EndpointRule(false, 0.0f, 25.0f))
    return OnlineRecognizerConfig(
        modelConfig = model,
        endpointConfig = endpoint,
        enableEndpoint = true,
        decodingMethod = "greedy_search")
  }

  /** Loads the model once; later calls reuse it. Throws with a readable reason. */
  private fun ensureRecognizer(): OnlineRecognizer {
    synchronized(loadLock) {
      recognizer?.let { return it }
      try {
        val r = OnlineRecognizer(assetManager = ctx.assets, config = buildConfig())
        recognizer = r
        loadError = null
        return r
      } catch (t: Throwable) {
        loadError = t.message ?: t.javaClass.simpleName
        Log.w(TAG, "ASR model load failed", t)
        throw t
      }
    }
  }

  /** True when the model files are in the app and nothing has failed to load. */
  @ReactMethod
  fun isReady(promise: Promise) {
    promise.resolve("tokens.txt" in assetFiles() && loadError == null)
  }

  /** Load the model in the background so the first sentence is not delayed. */
  @ReactMethod
  fun warmUp() {
    if (recognizer != null || "tokens.txt" !in assetFiles()) return
    Thread { try { ensureRecognizer() } catch (_: Throwable) {} }.start()
  }

  /* ------------------------------ events ----------------------------- */

  private fun emit(event: String, map: WritableMap?) {
    if (!ctx.hasActiveReactInstance()) return
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, map)
  }

  private fun emitText(text: String, final: Boolean) {
    emit("AmitVoiceResult", Arguments.createMap().apply {
      putString("text", text)
      putBoolean("final", final)
      putBoolean("sherpa", true)
    })
  }

  /** The English model writes in capitals; make it ordinary sentence text. */
  private fun tidy(raw: String): String {
    val t = raw.trim().lowercase().replace(Regex("\\s+"), " ")
    return if (t.isEmpty()) t else t.substring(0, 1).uppercase() + t.substring(1)
  }

  /* ----------------------------- listening --------------------------- */

  @ReactMethod
  fun listen() {
    val mine = ++session
    stopRequested = false
    MicGate.sttActive = true
    Thread {
      var stream: OnlineStream? = null
      var mic: AudioRecord? = null
      var aec: AcousticEchoCanceler? = null
      var ns: NoiseSuppressor? = null
      var agc: AutomaticGainControl? = null
      var failure: Throwable? = null
      try {
        val rec = ensureRecognizer()
        val s = rec.createStream()
        stream = s
        val m = openMic()
        mic = m
        val sid = m.audioSessionId
        runCatching { if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(sid)?.also { it.enabled = true } }
        runCatching { if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(sid)?.also { it.enabled = true } }
        runCatching { if (AutomaticGainControl.isAvailable()) agc = AutomaticGainControl.create(sid)?.also { it.enabled = true } }
        m.startRecording()

        val buf = ShortArray(1600) // 100 ms at 16 kHz
        val startedAt = SystemClock.elapsedRealtime()
        var lastText = ""
        var spokeAt = 0L
        while (mine == session) {
          val n = m.read(buf, 0, buf.size)
          check(n > 0) { "Mic read failed" }
          val samples = FloatArray(n) { buf[it] / 32768f }
          s.acceptWaveform(samples, SAMPLE_RATE)
          while (rec.isReady(s)) rec.decode(s)

          val text = rec.getResult(s).text.trim()
          val now = SystemClock.elapsedRealtime()
          if (text.isNotEmpty() && spokeAt == 0L) spokeAt = now
          if (text != lastText) {
            lastText = text
            if (text.isNotEmpty()) emitText(tidy(text), false)
          }

          val endpoint = rec.isEndpoint(s)
          if (endpoint && text.isNotEmpty()) break
          if (endpoint) rec.reset(s) // an empty quiet window: start over
          if (stopRequested) break
          // Nothing said for a long time: close this window, JS reopens it.
          if (spokeAt == 0L && now - startedAt > IDLE_MS) break
          if (spokeAt != 0L && now - spokeAt > MAX_UTTERANCE_MS) break
        }
        if (mine == session) {
          val finalText = tidy(rec.getResult(s).text)
          if (finalText.isNotEmpty()) emitText(finalText, true)
        }
      } catch (t: Throwable) {
        failure = t
      } finally {
        runCatching { aec?.release() }
        runCatching { ns?.release() }
        runCatching { agc?.release() }
        runCatching { mic?.stop() }
        runCatching { mic?.release() }
        runCatching { stream?.release() }
      }

      if (mine != session) return@Thread
      MicGate.sttActive = false
      val f = failure
      if (f != null) {
        Log.w(TAG, "ASR listen failed", f)
        emit("AmitVoiceSherpaFail", Arguments.createMap().apply {
          putString("message", f.message ?: f.javaClass.simpleName)
        })
      } else {
        emit("AmitVoiceEnd", null)
      }
    }.start()
  }

  private fun openMic(): AudioRecord {
    val min = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    val size = maxOf(min, 6400)
    // Like a phone call: echo cancellation, noise suppression and gain control
    // are on, so a video playing on the same phone is not mistaken for the user.
    var mic = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, SAMPLE_RATE,
        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
    if (mic.state != AudioRecord.STATE_INITIALIZED) {
      mic.release()
      mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
          AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, size)
    }
    check(mic.state == AudioRecord.STATE_INITIALIZED) { "Mic unavailable" }
    return mic
  }

  /** Finish now: whatever was heard so far becomes the final text. */
  @ReactMethod
  fun stop() {
    stopRequested = true
  }

  /** Throw the current window away. */
  @ReactMethod
  fun cancel() {
    if (MicGate.sttActive) MicGate.sttActive = false
    session++
  }

  companion object {
    private const val TAG = "AmitSherpaAsr"
    private const val ASSET_DIR = "asr"
    private const val SAMPLE_RATE = 16000
    private const val THREADS = 2
    private const val IDLE_MS = 9_000L
    private const val MAX_UTTERANCE_MS = 30_000L
  }
}
