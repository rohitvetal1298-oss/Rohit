package com.amit.ai

import android.Manifest
import android.content.pm.PackageManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Process
import android.util.Base64
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.sqrt

/**
 * Low-latency PCM transport primitives for Gemini Live.
 *
 * Capture format: 16,000 Hz / PCM 16-bit / mono / 20 ms frames.
 * Playback format: 24,000 Hz / PCM 16-bit / mono / streaming AudioTrack.
 *
 * This module intentionally does not perform STT or call a cloud API. JS owns
 * the WebSocket protocol; this class only captures and plays raw PCM safely.
 */
class GeminiLiveAudioModule(
  private val reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val INPUT_RATE = 16_000
    private const val OUTPUT_RATE = 24_000
    private const val FRAME_MS = 20
    private const val INPUT_SAMPLES_PER_FRAME = INPUT_RATE * FRAME_MS / 1_000
    private const val INPUT_BYTES_PER_FRAME = INPUT_SAMPLES_PER_FRAME * 2
    private const val VAD_MIN_RMS = 520.0
    private const val VAD_NOISE_MULTIPLIER = 2.1
    // While the assistant's own voice is coming out of the speaker (plus a short
    // tail) the mic only passes frames that are clearly louder than any echo.
    // Everything quieter is replaced by silence, so Gemini never hears itself,
    // yet a user who talks over the answer still gets through (barge-in).
    private const val ECHO_TAIL_MS = 120L
    private const val ECHO_GATE_MIN_RMS = 1800.0
    private const val ECHO_GATE_NOISE_MULTIPLIER = 5.0
    // Gemini's 24 kHz output is fairly quiet. A small, clamped software boost
    // makes it louder without audible distortion. Raise to 2.0f if still soft.
    private const val OUTPUT_GAIN = 1.6f
  }

  private val captureLock = Any()
  private val playbackLock = Any()
  // The executor can be shut down when the Activity is destroyed while this module
  // instance lives on (RN keeps modules alive across Activity recreation). A dead
  // executor makes every execute() throw RejectedExecutionException, so we always
  // go through submitPlayback(), which recreates it when needed.
  private val executorLock = Any()
  @Volatile private var playbackExecutor: ExecutorService = newPlaybackExecutor()

  private fun newPlaybackExecutor(): ExecutorService =
    Executors.newSingleThreadExecutor { r ->
      Thread(r, "AmitGeminiLivePlayback").apply { isDaemon = true }
    }

  private fun submitPlayback(task: Runnable) {
    synchronized(executorLock) {
      try {
        playbackExecutor.execute(task)
      } catch (_: RejectedExecutionException) {
        playbackExecutor = newPlaybackExecutor()
        playbackExecutor.execute(task)
      }
    }
  }
  private val playbackGeneration = AtomicLong(0L)
  private val captureRunning = AtomicBoolean(false)
  // Each capture owns a generation so an old reader cannot mutate a newer session.
  private val captureGeneration = AtomicLong(0L)

  @Volatile private var audioRecord: AudioRecord? = null
  @Volatile private var captureThread: Thread? = null
  @Volatile private var audioTrack: AudioTrack? = null
  @Volatile private var playbackStarted = false
  @Volatile private var ambientRms = 120.0
  @Volatile private var speechFrames = 0
  @Volatile private var silenceFrames = 0
  // Wall-clock moment (uptime ms) until which queued assistant audio is audible.
  @Volatile private var playbackEndsAtMs = 0L
  private var echoCanceler: AcousticEchoCanceler? = null
  private var noiseSuppressor: NoiseSuppressor? = null
  private var gainControl: AutomaticGainControl? = null

  // Audio routing state, saved so we can put the phone back as we found it.
  private var routingApplied = false
  private var savedMode = AudioManager.MODE_NORMAL
  private var savedSpeakerphone = false
  private var savedCallVolume = -1

  override fun getName(): String = "GeminiLiveAudio"

  init {
    reactContext.addLifecycleEventListener(object : com.facebook.react.bridge.LifecycleEventListener {
      override fun onHostResume() {
        emitSimple("AmitGeminiLiveHostResumed")
      }
      override fun onHostPause() {
        // VoiceCallService is a microphone|mediaPlayback foreground service.
        // Keep raw capture/playback alive while that user-started call is active;
        // otherwise Android would silently cut Gemini Live when the screen locks.
        if (!VoiceCallService.running) {
          stopCaptureInternal()
          interruptPlaybackInternal()
        }
      }
      override fun onHostDestroy() {
        releaseAll()
      }
    })
  }

  @ReactMethod
  fun startCapture(promise: Promise) {
    synchronized(captureLock) {
      if (captureRunning.get() && audioRecord != null) {
        promise.resolve(true)
        return
      }
      val previousThread = captureThread
      if (previousThread != null && previousThread.isAlive) {
        promise.reject("MIC_RESTARTING", "पिछला माइक्रोफोन session अभी बंद हो रहा है।")
        return
      }
      if (previousThread != null) captureThread = null
      if (reactContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        promise.reject("MIC_PERMISSION", "माइक्रोफोन की अनुमति नहीं मिली।")
        return
      }

      val minBuffer = AudioRecord.getMinBufferSize(
        INPUT_RATE,
        AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
      if (minBuffer <= 0) {
        promise.reject("AUDIO_RECORD_INIT", "16 kHz माइक्रोफोन ऑडियो शुरू नहीं हो सका।")
        return
      }

      val bufferBytes = maxOf(minBuffer, INPUT_BYTES_PER_FRAME * 8)
      val recorder = try {
        AudioRecord(
          // VOICE_COMMUNICATION turns on the phone's echo cancellation, which is
          // what stops Gemini Live from hearing its own answer through the speaker.
          MediaRecorder.AudioSource.VOICE_COMMUNICATION,
          INPUT_RATE,
          AudioFormat.CHANNEL_IN_MONO,
          AudioFormat.ENCODING_PCM_16BIT,
          bufferBytes
        )
      } catch (error: Throwable) {
        promise.reject("AUDIO_RECORD_INIT", error)
        return
      }

      if (recorder.state != AudioRecord.STATE_INITIALIZED) {
        runCatching { recorder.release() }
        promise.reject("AUDIO_RECORD_INIT", "माइक्रोफोन रिकॉर्डर initialize नहीं हुआ।")
        return
      }

      attachVoiceEffects(recorder)

      try {
        recorder.startRecording()
      } catch (error: Throwable) {
        releaseVoiceEffects()
        runCatching { recorder.release() }
        promise.reject("AUDIO_RECORD_START", error)
        return
      }

      val generation = captureGeneration.incrementAndGet()
      audioRecord = recorder
      MicGate.sttActive = true
      captureRunning.set(true)
      ambientRms = 120.0
      speechFrames = 0
      silenceFrames = 0
      val reader = Thread({ captureLoop(recorder, generation) }, "AmitGeminiLiveMic-$generation")
      captureThread = reader
      try {
        reader.priority = Thread.MAX_PRIORITY
        reader.start()
      } catch (error: Throwable) {
        captureRunning.set(false)
        audioRecord = null
        captureThread = null
        MicGate.sttActive = false
        runCatching { recorder.stop() }
        releaseVoiceEffects()
        runCatching { recorder.release() }
        promise.reject("AUDIO_RECORD_START", error)
        return
      }
      promise.resolve(true)
    }
  }

  private fun captureLoop(recorder: AudioRecord, generation: Long) {
    Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
    val buffer = ShortArray(INPUT_SAMPLES_PER_FRAME)
    try {
      while (captureRunning.get() && captureGeneration.get() == generation && audioRecord === recorder) {
        val read = recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
        if (read < 0) {
          // Any negative AudioRecord result is terminal for this reader. Retrying
          // ERROR_BAD_VALUE / ERROR_INVALID_OPERATION forever would spin the CPU.
          val reason = when (read) {
            AudioRecord.ERROR_DEAD_OBJECT -> "AudioRecord device was lost"
            AudioRecord.ERROR_BAD_VALUE -> "AudioRecord rejected the read buffer"
            AudioRecord.ERROR_INVALID_OPERATION -> "AudioRecord is not in recording state"
            else -> "AudioRecord read failed: $read"
          }
          if (captureRunning.get() && captureGeneration.get() == generation && audioRecord === recorder) {
            emitError("MIC_READ_$read", reason)
          }
          break
        }
        if (read == 0) {
          // A zero-length read can be transient on a few vendor audio HALs.
          // Back off instead of burning a CPU core in a tight loop.
          try { Thread.sleep(10) } catch (_: InterruptedException) { break }
          continue
        }
        // stopCapture() may unblock read() with one final frame; never forward
        // that stale frame after this reader's generation has been invalidated.
        if (!captureRunning.get() || captureGeneration.get() != generation || audioRecord !== recorder) break

        var sumSquares = 0.0
        for (i in 0 until read) {
          val sample = buffer[i].toInt()
          sumSquares += sample.toDouble() * sample.toDouble()
        }

        val rms = sqrt(sumSquares / read.coerceAtLeast(1))
        val threshold = maxOf(VAD_MIN_RMS, ambientRms * VAD_NOISE_MULTIPLIER)
        var speech = rms >= threshold

        // Echo gate: the assistant is audibly speaking right now.
        val assistantAudible = android.os.SystemClock.uptimeMillis() < playbackEndsAtMs + ECHO_TAIL_MS
        val echoGate = maxOf(ECHO_GATE_MIN_RMS, ambientRms * ECHO_GATE_NOISE_MULTIPLIER)
        val muteAsEcho = assistantAudible && rms < echoGate
        if (muteAsEcho) {
          speech = false
          java.util.Arrays.fill(buffer, 0, read, 0.toShort())
        }

        val pcm = ByteArray(read * 2)
        for (i in 0 until read) {
          val sample = buffer[i].toInt()
          pcm[i * 2] = (sample and 0xff).toByte()
          pcm[i * 2 + 1] = ((sample shr 8) and 0xff).toByte()
        }
        if (speech) {
          speechFrames++
          silenceFrames = 0
        } else {
          silenceFrames++
          // Adapt only during likely silence so sustained speech is not learned
          // as background noise and does not permanently raise the threshold.
          if (silenceFrames >= 3 && !muteAsEcho) ambientRms = ambientRms * 0.94 + rms * 0.06
        }

        emitPcm(pcm)
        emitVad(speech, rms, threshold)
      }
    } catch (error: Throwable) {
      if (captureRunning.get() && captureGeneration.get() == generation && audioRecord === recorder) {
        emitError("MIC_CAPTURE", error.message ?: "माइक्रोफोन पढ़ने में समस्या।")
      }
    } finally {
      val endedCurrentSession = synchronized(captureLock) {
        val isCurrent = captureGeneration.get() == generation && audioRecord === recorder
        if (isCurrent) {
          captureRunning.set(false)
          audioRecord = null
          MicGate.sttActive = false
        }
        if (captureThread === Thread.currentThread()) captureThread = null
        isCurrent
      }
      // The reader thread is the sole owner that releases its AudioRecord.
      // A stale reader must never change MicGate or emit an end event for a newer session.
      if (endedCurrentSession) releaseVoiceEffects()
      runCatching { recorder.release() }
      if (endedCurrentSession) emitSimple("AmitGeminiLiveCaptureEnded")
    }
  }

  /** Hardware/OS echo cancellation + noise suppression, when the phone has them. */
  private fun attachVoiceEffects(recorder: AudioRecord) {
    releaseVoiceEffects()
    val session = recorder.audioSessionId
    runCatching {
      if (AcousticEchoCanceler.isAvailable()) {
        echoCanceler = AcousticEchoCanceler.create(session)?.also { it.enabled = true }
      }
    }
    runCatching {
      if (NoiseSuppressor.isAvailable()) {
        noiseSuppressor = NoiseSuppressor.create(session)?.also { it.enabled = true }
      }
    }
    runCatching {
      if (AutomaticGainControl.isAvailable()) {
        gainControl = AutomaticGainControl.create(session)?.also { it.enabled = true }
      }
    }
  }

  private fun releaseVoiceEffects() {
    runCatching { echoCanceler?.release() }
    runCatching { noiseSuppressor?.release() }
    runCatching { gainControl?.release() }
    echoCanceler = null
    noiseSuppressor = null
    gainControl = null
  }

  private fun emitPcm(pcm: ByteArray) {
    val event = Arguments.createMap().apply {
      putString("base64", Base64.encodeToString(pcm, Base64.NO_WRAP))
      putString("mimeType", "audio/pcm;rate=16000")
      putInt("sampleRate", INPUT_RATE)
      putInt("channels", 1)
      putInt("bitsPerSample", 16)
    }
    emit("AmitGeminiLivePcm", event)
  }

  private fun emitVad(speech: Boolean, rms: Double, threshold: Double) {
    val event = Arguments.createMap().apply {
      putBoolean("speech", speech)
      putDouble("rms", rms)
      putDouble("threshold", threshold)
    }
    emit("AmitGeminiLiveSpeechActivity", event)
  }

  @ReactMethod
  fun stopCapture(promise: Promise) {
    stopCaptureInternal()
    promise.resolve(true)
  }

  private fun stopCaptureInternal() {
    val recorder: AudioRecord?
    val thread: Thread?
    synchronized(captureLock) {
      // Invalidate the reader before stopping it. Its finally block is then stale
      // and cannot clear the gate or publish an end event for a replacement session.
      captureGeneration.incrementAndGet()
      captureRunning.set(false)
      recorder = audioRecord
      thread = captureThread
      audioRecord = null
      MicGate.sttActive = false
    }
    if (recorder != null) {
      runCatching { recorder.stop() }
      // The reader thread exclusively releases the recorder after its blocking read exits.
    }
    if (thread != null && thread !== Thread.currentThread()) {
      runCatching { thread.join(1_000) }
    }
  }

  @ReactMethod
  fun startPlayback(promise: Promise) {
    synchronized(playbackLock) {
      val existing = audioTrack
      if (existing != null && existing.state == AudioTrack.STATE_INITIALIZED) {
        if (!playbackStarted) {
          runCatching { existing.play() }
          playbackStarted = true
        }
        promise.resolve(true)
        return
      }

      val minBuffer = AudioTrack.getMinBufferSize(
        OUTPUT_RATE,
        AudioFormat.CHANNEL_OUT_MONO,
        AudioFormat.ENCODING_PCM_16BIT
      )
      if (minBuffer <= 0) {
        promise.reject("AUDIO_TRACK_INIT", "24 kHz ऑडियो आउटपुट शुरू नहीं हो सका।")
        return
      }

      val bufferBytes = maxOf(minBuffer, OUTPUT_RATE * 2 / 5) // ~400 ms
      val track = try {
        AudioTrack.Builder()
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build()
          )
          .setAudioFormat(
            AudioFormat.Builder()
              .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
              .setSampleRate(OUTPUT_RATE)
              .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
              .build()
          )
          .setTransferMode(AudioTrack.MODE_STREAM)
          .setBufferSizeInBytes(bufferBytes)
          .build()
      } catch (error: Throwable) {
        promise.reject("AUDIO_TRACK_INIT", error)
        return
      }

      if (track.state != AudioTrack.STATE_INITIALIZED) {
        runCatching { track.release() }
        promise.reject("AUDIO_TRACK_INIT", "AudioTrack initialize नहीं हुआ।")
        return
      }

      audioTrack = track
      try {
        track.play()
        playbackStarted = true
        routeToLoudSpeaker()
        promise.resolve(true)
      } catch (error: Throwable) {
        audioTrack = null
        playbackStarted = false
        runCatching { track.release() }
        promise.reject("AUDIO_TRACK_START", error)
      }
    }
  }

  @ReactMethod
  fun playPcmBase64(base64: String, promise: Promise) {
    val bytes = try {
      Base64.decode(base64, Base64.DEFAULT)
    } catch (error: IllegalArgumentException) {
      promise.reject("AUDIO_DECODE", "Gemini से मिला ऑडियो decode नहीं हुआ।", error)
      return
    }
    if (bytes.isEmpty() || bytes.size % 2 != 0) {
      promise.reject("AUDIO_FORMAT", "Gemini PCM chunk का आकार गलत है।")
      return
    }

    val track = audioTrack
    if (track == null || track.state != AudioTrack.STATE_INITIALIZED || !playbackStarted) {
      promise.reject("AUDIO_NOT_READY", "AudioTrack अभी तैयार नहीं है।")
      return
    }

    applyGain(bytes)

    // Remember how long this audio keeps the speaker busy, for the echo gate.
    val now = android.os.SystemClock.uptimeMillis()
    val audioMs = bytes.size / 2L * 1_000L / OUTPUT_RATE
    playbackEndsAtMs = maxOf(now, playbackEndsAtMs) + audioMs

    val generation = playbackGeneration.get()
    try {
      submitPlayback(Runnable {
      try {
        if (generation != playbackGeneration.get()) {
          promise.resolve(false)
          return@Runnable
        }
        var offset = 0
        while (offset < bytes.size && generation == playbackGeneration.get()) {
          val written = track.write(bytes, offset, bytes.size - offset, AudioTrack.WRITE_BLOCKING)
          if (written < 0) throw IllegalStateException("AudioTrack write error: $written")
          if (written == 0) break
          offset += written
        }
        promise.resolve(generation == playbackGeneration.get())
      } catch (error: Throwable) {
        promise.reject("AUDIO_PLAYBACK", error)
      }
      })
    } catch (error: Throwable) {
      promise.reject("AUDIO_PLAYBACK", error)
    }
  }

  /** Immediate barge-in: invalidate queued chunks, pause, flush and resume empty. */
  @ReactMethod
  fun interruptPlayback(promise: Promise) {
    interruptPlaybackInternal()
    promise.resolve(true)
  }

  private fun interruptPlaybackInternal() {
    playbackGeneration.incrementAndGet()
    playbackEndsAtMs = 0L
    synchronized(playbackLock) {
      val track = audioTrack ?: return
      runCatching {
        if (track.playState == AudioTrack.PLAYSTATE_PLAYING) track.pause()
        track.flush()
        if (playbackStarted && track.playState != AudioTrack.PLAYSTATE_PLAYING) track.play()
      }
    }
  }

  @ReactMethod
  fun stopPlayback(promise: Promise) {
    releasePlayback()
    promise.resolve(true)
  }

  private fun releasePlayback() {
    playbackGeneration.incrementAndGet()
    playbackEndsAtMs = 0L
    synchronized(playbackLock) {
      val track = audioTrack
      audioTrack = null
      playbackStarted = false
      if (track != null) {
        runCatching { track.pause() }
        runCatching { track.flush() }
        runCatching { track.stop() }
        runCatching { track.release() }
      }
    }
    restoreRouting()
  }

  @ReactMethod
  fun stopAll(promise: Promise) {
    stopCaptureInternal()
    releasePlayback()
    promise.resolve(true)
  }

  private fun releaseAll() {
    stopCaptureInternal()
    releasePlayback()
    // Do NOT shut the executor down here: the module outlives the Activity.
    // Just drop queued chunks; submitPlayback() recreates the pool if needed.
    runCatching { synchronized(executorLock) { playbackExecutor.shutdownNow() } }
  }


  /** Multiply 16-bit little-endian PCM in place, clamping to avoid wrap-around. */
  private fun applyGain(bytes: ByteArray) {
    if (OUTPUT_GAIN == 1.0f) return
    var i = 0
    while (i + 1 < bytes.size) {
      val sample = (bytes[i].toInt() and 0xFF) or (bytes[i + 1].toInt() shl 8)
      val boosted = (sample.toShort().toInt() * OUTPUT_GAIN).toInt()
        .coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt())
      bytes[i] = (boosted and 0xFF).toByte()
      bytes[i + 1] = ((boosted shr 8) and 0xFF).toByte()
      i += 2
    }
  }

  private fun isPrivateOutput(type: Int): Boolean =
    type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
      type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
      type == AudioDeviceInfo.TYPE_USB_HEADSET ||
      type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
      type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
      (Build.VERSION.SDK_INT >= 31 && type == AudioDeviceInfo.TYPE_BLE_HEADSET)

  /**
   * Because the track uses USAGE_VOICE_COMMUNICATION, Android may play it through
   * the earpiece and at the (often low) call volume, even if media volume is full.
   * Force the loud bottom speaker and raise the call volume. If headphones or a
   * Bluetooth headset are connected we leave routing alone.
   */
  private fun routeToLoudSpeaker() {
    runCatching {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val headsetConnected = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { isPrivateOutput(it.type) }
      if (headsetConnected) return
      if (!routingApplied) {
        savedMode = am.mode
        @Suppress("DEPRECATION")
        savedSpeakerphone = am.isSpeakerphoneOn
        savedCallVolume = am.getStreamVolume(AudioManager.STREAM_VOICE_CALL)
        routingApplied = true
      }
      am.mode = AudioManager.MODE_IN_COMMUNICATION
      if (Build.VERSION.SDK_INT >= 31) {
        val speaker = am.availableCommunicationDevices
          .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
        if (speaker != null) am.setCommunicationDevice(speaker)
      } else {
        @Suppress("DEPRECATION")
        am.isSpeakerphoneOn = true
      }
      am.setStreamVolume(
        AudioManager.STREAM_VOICE_CALL,
        am.getStreamMaxVolume(AudioManager.STREAM_VOICE_CALL),
        0
      )
    }
  }

  private fun restoreRouting() {
    if (!routingApplied) return
    routingApplied = false
    runCatching {
      val am = reactContext.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      if (Build.VERSION.SDK_INT >= 31) {
        am.clearCommunicationDevice()
      } else {
        @Suppress("DEPRECATION")
        am.isSpeakerphoneOn = savedSpeakerphone
      }
      am.mode = savedMode
      if (savedCallVolume >= 0) am.setStreamVolume(AudioManager.STREAM_VOICE_CALL, savedCallVolume, 0)
    }
  }

  private fun emitError(code: String, message: String) {
    val event = Arguments.createMap().apply {
      putString("code", code)
      putString("message", message)
    }
    emit("AmitGeminiLiveAudioError", event)
  }

  private fun emitSimple(name: String) {
    emit(name, Arguments.createMap())
  }

  private fun emit(name: String, payload: com.facebook.react.bridge.WritableMap) {
    if (!reactContext.hasActiveReactInstance()) return
    reactContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(name, payload)
  }
}
