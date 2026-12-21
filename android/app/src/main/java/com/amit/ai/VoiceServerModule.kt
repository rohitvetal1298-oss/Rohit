package com.amit.ai

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Custom voice server: POST /tts {text,voice} -> mp3, POST /stt multipart "file" -> {text}. */
class VoiceServerModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "AmitVoiceServer"

  @Volatile private var session = 0
  @Volatile private var stopRequested = false

  /**
   * One shared memory of "the server is down" for STT and TTS.
   * Without it every turn (and every sentence) tried the dead server first and
   * waited for the timeout, so the fallback looked broken. After a failure the
   * server is skipped for DOWN_MS; the next try re-checks /health first.
   */
  @Volatile private var downUntil = 0L
  @Volatile private var outage = false
  @Volatile private var lastOk = 0L
  /** Session whose parallel /health check failed while it was still recording. */
  @Volatile private var abortedSession = -1
  @Volatile private var abortedFirst = false

  private fun isDownNow() = System.currentTimeMillis() < downUntil

  /** Returns true when this is the first failure of a new outage (so the user is told once). */
  private fun markDown(): Boolean {
    val first = !outage
    outage = true
    downUntil = System.currentTimeMillis() + DOWN_MS
    return first
  }

  private fun markUp() {
    outage = false
    downUntil = 0L
    lastOk = System.currentTimeMillis()
  }

  /** GET /health with short timeouts. True only for HTTP 200 and status "online". */
  private fun healthy(base: String): Boolean {
    return try {
      val c = URL("$base/health").openConnection() as HttpURLConnection
      c.requestMethod = "GET"
      c.connectTimeout = 2500
      c.readTimeout = 3000
      c.setRequestProperty("ngrok-skip-browser-warning", "true")
      if (c.responseCode != 200) return false
      c.inputStream.bufferedReader().readText().contains("online")
    } catch (e: Exception) {
      false
    }
  }

  @ReactMethod
  fun isDown(promise: Promise) {
    promise.resolve(isDownNow())
  }

  private fun open(url: String, type: String, readMs: Int) =
      (URL(url).openConnection() as HttpURLConnection).apply {
        requestMethod = "POST"
        doOutput = true
        connectTimeout = 3000
        readTimeout = readMs
        setRequestProperty("Content-Type", type)
        setRequestProperty("ngrok-skip-browser-warning", "true")
      }

  /** Downloads into filesDir/clips so AmitVoice.playClip can play it. */
  @ReactMethod
  fun synthesize(base: String, text: String, voice: String, promise: Promise) {
    if (isDownNow()) {
      // Fail at once: JS falls back to the phone voice without waiting for a timeout.
      promise.reject("voice_server_down", "Voice Server is down")
      return
    }
    Thread {
      try {
        val c = open("$base/tts", "application/json", 15000)
        c.outputStream.use {
          it.write(JSONObject().put("text", text).put("voice", voice).toString().toByteArray())
        }
        check(c.responseCode == 200) { "HTTP ${c.responseCode}" }
        check(c.contentType?.startsWith("audio") == true) { "Server did not send audio" }
        val dir = File(ctx.filesDir, "clips").apply { mkdirs() }
        dir.listFiles { f -> f.name.startsWith("server-") && System.currentTimeMillis() - f.lastModified() > 600000 }
            ?.forEach { it.delete() }
        val out = File.createTempFile("server-", ".mp3", dir)
        c.inputStream.use { input -> out.outputStream().use { input.copyTo(it) } }
        markUp()
        promise.resolve(out.absolutePath)
      } catch (e: Exception) {
        markDown()
        promise.reject("voice_server_tts", e.message ?: "TTS failed", e)
      }
    }.start()
  }

  private fun emit(event: String, map: WritableMap?) {
    if (!ctx.hasActiveReactInstance()) return
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, map)
  }

  /** Tell JS to listen with the phone's own recogniser instead. `first` = first failure of this outage. */
  private fun failOver(first: Boolean) {
    MicGate.sttActive = false
    emit("AmitVoiceServerSttFail", Arguments.createMap().apply { putBoolean("first", first) })
  }

  @ReactMethod
  fun listen(base: String) {
    val mine = ++session
    stopRequested = false
    MicGate.sttActive = true
    Thread {
      try {
        if (isDownNow()) {
          // Known to be down: no recording, no waiting.
          if (mine == session) failOver(false)
          return@Thread
        }
        if (outage || System.currentTimeMillis() - lastOk > STALE_MS) {
          // Recording starts at once so no first word is lost; the server is
          // checked in parallel and the recording is dropped if it is dead.
          Thread {
            if (healthy(base)) {
              markUp()
            } else {
              val first = markDown()
              abortedFirst = first
              abortedSession = mine
            }
          }.start()
        }
        val pcm = record(mine)
        if (mine != session) return@Thread
        if (abortedSession == mine) {
          failOver(abortedFirst)
          return@Thread
        }
        if (pcm != null) {
          // The mic is closed while the server works: tell JS it is not a dead mic.
          emit("AmitVoiceServerBusy", null)
          val text = try {
            transcribe(base, pcm)
          } catch (e: Exception) {
            if (mine != session) return@Thread
            failOver(markDown())
            return@Thread
          }
          markUp()
          if (mine != session) return@Thread
          if (text.isNotBlank() && !isJunk(text)) {
            emit("AmitVoiceResult", Arguments.createMap().apply {
              putString("text", text)
              putBoolean("final", true)
              // JS strips Whisper's own prompt out of server transcripts.
              putBoolean("server", true)
            })
          }
        }
        MicGate.sttActive = false
        emit("AmitVoiceEnd", null)
      } catch (e: Exception) {
        if (mine != session) return@Thread
        failOver(false)
      }
    }.start()
  }

  /** Whisper invents these from noise. (Its own prompt is handled in JS, which keeps any real words.) */
  private fun isJunk(text: String): Boolean {
    val words = text.lowercase().split(Regex("[\\s.,!?।]+")).filter { it.isNotEmpty() }
    if (words.isEmpty() || words.all { it == "the" || it == "you" }) return true
    val joined = words.joinToString(" ")
    return joined == "thank you for watching"
  }

  /**
   * 16 kHz mono; ends after 1.5 s of silence (relative to how loud the speaker was).
   * Null when nothing was said. Only the spoken part (plus a short margin) is
   * returned: Whisper invents text from long silent lead-ins and tails.
   */
  private fun record(mine: Int): ByteArray? {
    val rate = 16000
    val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    // Like a phone call: VOICE_COMMUNICATION switches on the phone's echo
    // cancellation, noise suppression and gain control, so a video or song playing
    // on the same phone is removed from the mic and only the speaker is heard.
    var mic = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate,
        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 6400))
    if (mic.state != AudioRecord.STATE_INITIALIZED) {
      mic.release()
      mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate,
          AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 6400))
    }
    var aec: AcousticEchoCanceler? = null
    var ns: NoiseSuppressor? = null
    var agc: AutomaticGainControl? = null
    try {
      check(mic.state == AudioRecord.STATE_INITIALIZED) { "Mic unavailable" }
      val sid = mic.audioSessionId
      runCatching { if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(sid)?.also { it.enabled = true } }
      runCatching { if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(sid)?.also { it.enabled = true } }
      runCatching { if (AutomaticGainControl.isAvailable()) agc = AutomaticGainControl.create(sid)?.also { it.enabled = true } }
      mic.startRecording()
      val pieces = ArrayList<ShortArray>()
      val buf = ShortArray(1600) // 100 ms
      var floor = 1500.0 // quietest level heard, i.e. the background
      var peak = 0.0 // recent speech loudness
      var spoken = false
      var quiet = 0
      var voiced = 0 // chunks clearly above the background (a fan is steady, so it never counts)
      var run = 0 // current run of voiced chunks
      var bestRun = 0 // longest run: speech is continuous, a click or a knock is not
      var maxLevel = 0.0
      var firstVoiced = -1
      var lastVoiced = -1
      var chunks = 0
      while (mine == session && !stopRequested && chunks < 200 && abortedSession != mine) {
        val n = mic.read(buf, 0, buf.size)
        check(n > 0) { "Mic read failed" }
        chunks++
        var sum = 0.0
        for (i in 0 until n) sum += buf[i].toDouble() * buf[i]
        val level = Math.sqrt(sum / n)
        floor = minOf(level, floor * 1.01)
        peak = maxOf(level, peak * 0.98)
        // Background noise stays well below the speaker's own level, so it counts as silence.
        // Never above 30% of the speaker's level, so soft words are not mistaken for silence.
        val gate = maxOf(250.0, minOf(peak * 0.3, maxOf(floor * 1.5, peak * 0.12)))
        val loud = level > gate && (spoken || (level > 350.0 && level > floor * 1.5))
        if (loud && level > floor * 2.0) {
          voiced++
          run++
          if (run > bestRun) bestRun = run
          if (firstVoiced < 0) firstVoiced = pieces.size
          lastVoiced = pieces.size
          if (level > maxLevel) maxLevel = level
        } else {
          run = 0
        }
        if (loud) { spoken = true; quiet = 0 } else quiet++
        pieces.add(buf.copyOf(n))
        if (spoken && quiet >= 15) break
        if (!spoken && chunks >= 70) break
      }
      // Short commands ("ruko") still pass: 3 voiced chunks, 2 of them back to back.
      if (voiced < 3 || bestRun < 2 || firstVoiced < 0) return null
      if (maxLevel < maxOf(500.0, floor * 2.5)) return null
      val from = maxOf(0, firstVoiced - 3)
      val to = minOf(pieces.size - 1, lastVoiced + 4)
      val out = ByteArrayOutputStream()
      for (i in from..to) {
        val piece = pieces[i]
        val bytes = ByteBuffer.allocate(piece.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        bytes.asShortBuffer().put(piece)
        out.write(bytes.array())
      }
      return out.toByteArray()
    } finally {
      runCatching { aec?.release() }
      runCatching { ns?.release() }
      runCatching { agc?.release() }
      mic.release()
    }
  }

  private fun transcribe(base: String, pcm: ByteArray): String {
    val boundary = "amit${System.currentTimeMillis()}"
    val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    h.put("RIFF".toByteArray()).putInt(36 + pcm.size).put("WAVEfmt ".toByteArray())
    h.putInt(16).putShort(1).putShort(1).putInt(16000).putInt(32000).putShort(2).putShort(16)
    h.put("data".toByteArray()).putInt(pcm.size)
    val c = open("$base/stt", "multipart/form-data; boundary=$boundary", 12000)
    c.outputStream.use {
      it.write("--$boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"speech.wav\"\r\nContent-Type: audio/wav\r\n\r\n".toByteArray())
      it.write(h.array())
      it.write(pcm)
      it.write("\r\n--$boundary--\r\n".toByteArray())
    }
    check(c.responseCode == 200) { "HTTP ${c.responseCode}" }
    return JSONObject(c.inputStream.bufferedReader().readText()).getString("text").trim()
  }

  /** Finish the recording now and transcribe it. */
  @ReactMethod
  fun stop() {
    stopRequested = true
  }

  /** Discard the utterance. */
  @ReactMethod
  fun cancel() {
    if (MicGate.sttActive) MicGate.sttActive = false
    session++
  }

  companion object {
    /** How long a failed server is skipped before it is tried again. */
    private const val DOWN_MS = 30_000L
    /** Without a success this recently, /health is checked in parallel with the recording. */
    private const val STALE_MS = 20_000L
  }
}
