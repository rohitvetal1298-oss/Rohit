package com.amit.ai

import android.content.Intent
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/** Partial text unchanged this long (3+ words) = the user has finished speaking. */
private const val EARLY_END_MS = 380L
/** Same for one or two words ("haan", "stop"): wait a little longer for the rest. */
private const val EARLY_END_SHORT_MS = 650L

/**
 * Text-to-speech and speech-to-text, written directly against the Android
 * framework so there is no third-party dependency to rot.
 *
 * JS side: src/lib/voice.ts
 *   NativeModules.AmitVoice.speak(text, rate)
 *   NativeModules.AmitVoice.startListening() / stopListening() / cancel()
 * Events: AmitVoiceResult {text, final} | AmitVoiceError {message} | AmitVoiceEnd
 */
class AmitVoiceModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

  init {
    // Mic arbitration: the wake-word service must let go of the mic while the
    // app is visible, otherwise Google's recogniser cannot record at all.
    ctx.addLifecycleEventListener(object : com.facebook.react.bridge.LifecycleEventListener {
      override fun onHostResume() { MicGate.appVisible = true }
      override fun onHostPause() { MicGate.appVisible = false }
      override fun onHostDestroy() {
        MicGate.appVisible = false
        MicGate.sttActive = false
      }
    })
  }

  private val main = Handler(Looper.getMainLooper())
  private var tts: TextToSpeech? = null
  private var ttsReady = false
  private var recognizer: SpeechRecognizer? = null
  private var sttSessionId = 0L
  private var sttRecognizerGeneration = 0L
  private var sttSessionActive = false
  private var sttStopRequested = false
  private var sttRetryCount = 0
  private var sttRetryRunnable: Runnable? = null
  private var player: MediaPlayer? = null
  private var speechAudioFocusHeld = false
  private val speechAudioFocusListener =
      AudioManager.OnAudioFocusChangeListener { change ->
        // Do not restart or overlap speech after another app takes permanent focus.
        if (change == AudioManager.AUDIOFOCUS_LOSS) {
          main.post {
            stopSpeaking()
            stopCloud()
          }
        }
      }

  /**
   * Utterance bookkeeping.
   *
   * Every speak() call carries an id chosen by JS. Only events for the *active*
   * id are forwarded: a flushed/replaced utterance reports onStop(interrupted)
   * one bridge-hop later, and without this filter that stale event would clear
   * the state of the utterance that just started — which made the speaker
   * button flip back to "speak" while audio was still playing.
   */
  private var activeUtterance: String? = null
  // Every utterance handed to the engine and not yet finished (speak + speakAdd), so
  // sentences queued back-to-back play without a JS round-trip gap between them.
  private val queuedUtterances = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
  private var cloudUtterance: String? = null

  /** Pre-synthesized chunks waiting for playback. They are app-private WAV files. */
  private data class PreparedLocalAudio(val file: java.io.File, val generation: Long)
  private val preparedLocalAudio = ConcurrentHashMap<String, PreparedLocalAudio>()
  private val localAudioGeneration = AtomicLong(0L)

  private var ttsEngineName: String = ""
  private var ttsLanguage: String = ""

  init {
    // Prepared WAVs are transient queue data. A process restart invalidates
    // their JS tokens, so remove any leftovers from the previous process.
    ctx.cacheDir.listFiles { file ->
      file.name.startsWith("tts_prepared_") && file.extension == "wav"
    }?.forEach { runCatching { it.delete() } }

    tts = TextToSpeech(ctx) { status ->
      if (status == TextToSpeech.SUCCESS) {
        // The device may have an engine but no voice data for the user's
        // language (this phone has no default synth configured at all). Try the
        // locale, then fall back, and record what actually worked so JS can
        // tell the user instead of playing silence.
        val candidates = listOf(
            Locale.getDefault(),
            Locale.US,
            Locale.ENGLISH,
        )
        var chosen: Locale? = null
        for (loc in candidates) {
          val res = runCatching { tts?.isLanguageAvailable(loc) }.getOrNull() ?: -2
          if (res >= TextToSpeech.LANG_AVAILABLE) {
            runCatching { tts?.language = loc }
            chosen = loc
            break
          }
        }

        ttsEngineName = runCatching { tts?.defaultEngine }.getOrNull() ?: ""
        if (chosen == null) {
          ttsReady = false
          emitError(
              "No voice data for this language. Open Settings › Text-to-speech to install it.",
              "tts",
          )
          return@TextToSpeech
        }
        ttsLanguage = chosen.toLanguageTag()

        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(utteranceId: String?) {
            if (utteranceId != null && queuedUtterances.contains(utteranceId)) {
              activeUtterance = utteranceId
              emit("AmitVoiceSpeakingStart", idBundle(utteranceId))
            }
          }

          override fun onDone(utteranceId: String?) = finishUtterance(utteranceId)

          @Deprecated("Deprecated in Java")
          override fun onError(utteranceId: String?) = finishUtterance(utteranceId)

          override fun onStop(utteranceId: String?, interrupted: Boolean) =
              finishUtterance(utteranceId)
        })
        ttsReady = true
        warmDeviceEngine()
      } else {
        ttsReady = false
        emitError(
            "No text-to-speech engine on this phone. Install or enable one in Settings › Text-to-speech.",
            "tts",
        )
      }
    }
  }

  /**
   * Make the system TTS engine bind and spin up now, with a silent utterance, so
   * the first real sentence does not pay the engine's cold-start delay.
   */
  private fun warmDeviceEngine() {
    runCatching {
      if (ttsReady) tts?.playSilentUtterance(1L, TextToSpeech.QUEUE_ADD, "amitai-warm")
    }
  }

  @ReactMethod
  fun warmDeviceTts() {
    warmDeviceEngine()
  }

  /** What the speech engine actually ended up being. */
  @ReactMethod
  fun ttsStatus(promise: com.facebook.react.bridge.Promise) {
    try {
      val map = Arguments.createMap()
      map.putBoolean("ready", ttsReady)
      map.putString("engine", ttsEngineName)
      map.putString("language", ttsLanguage)
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("tts_status", e)
    }
  }

  /** Open the system text-to-speech screen so voice data can be installed. */
  @ReactMethod
  fun openTtsSettings() {
    main.post {
      val intents = listOf(
          Intent("com.android.settings.TTS_SETTINGS"),
          Intent(android.provider.Settings.ACTION_SETTINGS),
      )
      for (i in intents) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
          ctx.startActivity(i)
          return@post
        } catch (_: Exception) {
        }
      }
    }
  }

  private fun idBundle(id: String): Bundle =
      Bundle().apply { putString("id", id) }

  /** Report the end of an utterance once, and only if it is still the active one. */
  private fun finishUtterance(id: String?) {
    if (id == null || !queuedUtterances.remove(id)) return
    if (activeUtterance == id) activeUtterance = null
    if (queuedUtterances.isEmpty()) abandonSpeechAudioFocus()
    emit("AmitVoiceSpeakingEnd", idBundle(id))
  }

  override fun getName() = "AmitVoice"

  private fun emit(event: String, payload: Bundle?) {
    if (!ctx.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    payload?.keySet()?.forEach { key ->
      when (val v = payload.get(key)) {
        is String -> map.putString(key, v)
        is Boolean -> map.putBoolean(key, v)
        else -> map.putString(key, v?.toString() ?: "")
      }
    }
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(event, map)
  }

  private fun emitText(text: String, final: Boolean) {
    if (!ctx.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    map.putString("text", text)
    map.putBoolean("final", final)
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("AmitVoiceResult", map)
  }

  /**
   * `source` tells JS which subsystem failed: "stt" or "tts". Both used to be
   * bare AmitVoiceError events, so a recogniser silence timeout was mistaken
   * for the spoken answer failing and cut the conversation short.
   */
  private fun emitError(message: String, source: String, code: Int? = null, id: String? = null) {
    if (!ctx.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    map.putString("message", message)
    map.putString("source", source)
    if (code != null) map.putInt("code", code)
    if (id != null) map.putString("id", id)
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("AmitVoiceError", map)
  }

  /* ----------------------- large JSON storage ------------------------- */

  /**
   * Store a large JSON blob on the app-private external files dir
   * (/sdcard/Android/data/com.amit.ai/files/amitai/).
   *
   * This directory is app-private on Android 10+ (scoped storage), so no
   * WRITE_EXTERNAL_STORAGE permission is needed. It survives app restarts and
   * is far larger than SharedPreferences or AsyncStorage's SQLite ceiling.
   *
   * Used for conversation transcripts when the user enables SD-card storage in
   * Settings.
   */
  @ReactMethod
  fun saveLargeJson(key: String, value: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val dir = storageDir()
      if (!dir.exists()) dir.mkdirs()
      val file = java.io.File(dir, key)
      file.outputStream().use { out ->
        out.write(value.toByteArray(Charsets.UTF_8))
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("large_write", e)
    }
  }

  @ReactMethod
  fun loadLargeJson(key: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val dir = storageDir()
      if (!dir.exists()) {
        promise.resolve(null)
        return
      }
      val actual = java.io.File(dir, key)
      if (!actual.exists() || !actual.isFile) {
        // one-time move from the old app-private "amitai" folder
        val old = java.io.File(legacyDir(), key)
        if (old.exists() && old.isFile) {
          try {
            old.copyTo(actual, overwrite = true)
            old.delete()
          } catch (_: Exception) {
          }
        }
      }
      if (!actual.exists() || !actual.isFile) {
        promise.resolve(null)
        return
      }
      val text = actual.readText(Charsets.UTF_8)
      promise.resolve(if (text.isBlank()) null else text)
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun deleteLargeJson(key: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val file = java.io.File(storageDir(), key)
      if (file.exists()) file.delete()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("large_delete", e)
    }
  }

  @ReactMethod
  fun hasLargeStorage(promise: com.facebook.react.bridge.Promise) {
    try {
      val dir = storageDir()
      promise.resolve(dir.canWrite())
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  /* ------------------------------ backups ----------------------------- */

  /**
   * Backups of the state a reinstall destroys (settings, memory, schedules).
   * They live in `<storage>/backup/` next to conversations.json, so the user can
   * copy one off the phone with any file manager.
   */
  private fun backupDir(): java.io.File {
    val dir = java.io.File(storageDir(), "backup")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  /** Only our own names get through: no slashes, no traversal, no surprises. */
  private fun backupFile(name: String): java.io.File? {
    val safe = name.trim()
    if (safe.isEmpty() || safe.length > 96) return null
    if (!safe.matches(Regex("[A-Za-z0-9._-]+"))) return null
    if (!safe.endsWith(".json")) return null
    return java.io.File(backupDir(), safe)
  }

  @ReactMethod
  fun writeBackup(name: String, value: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val file = backupFile(name)
          ?: return promise.reject("backup_name", "Invalid backup file name")
      // write-then-rename, so a process death mid-write cannot leave a
      // half-file that restore will happily parse into nothing
      val tmp = java.io.File(file.parentFile, file.name + ".tmp")
      tmp.outputStream().use { out -> out.write(value.toByteArray(Charsets.UTF_8)) }
      if (!tmp.renameTo(file)) {
        tmp.copyTo(file, overwrite = true)
        tmp.delete()
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("backup_write", e)
    }
  }

  @ReactMethod
  fun listBackups(promise: com.facebook.react.bridge.Promise) {
    try {
      val dir = backupDir()
      val files = dir.listFiles { f -> f.isFile && f.name.endsWith(".json") } ?: emptyArray()
      val arr = com.facebook.react.bridge.Arguments.createArray()
      for (f in files.sortedByDescending { it.lastModified() }) {
        val m = com.facebook.react.bridge.Arguments.createMap()
        m.putString("name", f.name)
        m.putDouble("bytes", f.length().toDouble())
        m.putDouble("at", f.lastModified().toDouble())
        arr.pushMap(m)
      }
      promise.resolve(jsonOf(arr))
    } catch (e: Exception) {
      promise.resolve("[]")
    }
  }

  /** org.json is on every Android build, no dependency needed. */
  private fun jsonOf(arr: com.facebook.react.bridge.WritableArray): String =
      org.json.JSONArray(arr.toArrayList()).toString()

  @ReactMethod
  fun readBackup(name: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val file = backupFile(name) ?: return promise.resolve(null)
      if (!file.exists()) return promise.resolve(null)
      promise.resolve(file.readText(Charsets.UTF_8))
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  @ReactMethod
  fun deleteBackup(name: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val file = backupFile(name) ?: return promise.resolve(false)
      promise.resolve(if (file.exists()) file.delete() else false)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  /* -------------------------- screen protection ----------------------- */

  /**
   * FLAG_SECURE: no screenshots, and a blank card in the recents switcher.
   * Used by the app lock; harmless when the lock is off and the toggle is off.
   */
  @ReactMethod
  fun setSecureScreen(secure: Boolean, promise: com.facebook.react.bridge.Promise) {
    try {
      val activity = ctx.currentActivity
      if (activity == null) {
        promise.resolve(false)
        return
      }
      activity.runOnUiThread {
        val flag = android.view.WindowManager.LayoutParams.FLAG_SECURE
        if (secure) activity.window.addFlags(flag) else activity.window.clearFlags(flag)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("secure_screen", e)
    }
  }

  /* ---------------------------- chat storage -------------------------- */

  /**
   * /sdcard/AmitAI when All-files access is granted (visible in any file
   * manager), otherwise Android/data/com.amit.ai/files/AmitAI which is always
   * writable and needs no permission.
   */
  private fun storageDir(): java.io.File {
    if (android.os.Build.VERSION.SDK_INT >= 30) {
      if (android.os.Environment.isExternalStorageManager()) {
        val root = java.io.File(android.os.Environment.getExternalStorageDirectory(), "AmitAI")
        if (root.exists() || root.mkdirs()) return root
      }
    } else {
      val root = java.io.File(android.os.Environment.getExternalStorageDirectory(), "AmitAI")
      if (root.exists() || root.mkdirs()) return root
    }
    return java.io.File(ctx.getExternalFilesDir(null), "AmitAI").apply { mkdirs() }
  }

  private fun legacyDir() = java.io.File(ctx.getExternalFilesDir(null), "amitai")

  @ReactMethod
  fun storageInfo(promise: com.facebook.react.bridge.Promise) {
    try {
      val dir = storageDir()
      val m = com.facebook.react.bridge.Arguments.createMap()
      m.putString("path", dir.absolutePath)
      m.putBoolean(
          "legacy",
          android.os.Build.VERSION.SDK_INT < 30 || android.os.Environment.isExternalStorageManager()
      )
      m.putBoolean("writable", dir.canWrite())
      m.putDouble("freeMb", (dir.usableSpace / (1024 * 1024)).toDouble())
      promise.resolve(m)
    } catch (e: Exception) {
      promise.reject("storage_info", e)
    }
  }

  @ReactMethod
  fun requestAllFiles(promise: com.facebook.react.bridge.Promise) {
    try {
      if (android.os.Build.VERSION.SDK_INT >= 30) {
        val i = Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
        i.data = android.net.Uri.parse("package:" + ctx.packageName)
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        ctx.startActivity(i)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("all_files", e)
    }
  }

  /**
   * Speech output is a short, user-requested foreground/background playback.
   * Hold transient music focus only while TTS/MediaPlayer is actually active.
   * SpeechRecognizer owns its own capture session; we deliberately do not
   * switch the device into MODE_IN_COMMUNICATION.
   */
  private fun requestSpeechAudioFocus(): Boolean {
    if (speechAudioFocusHeld) return true
    return try {
      val manager = ctx.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager
      val result = manager.requestAudioFocus(
          speechAudioFocusListener,
          AudioManager.STREAM_MUSIC,
          AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
      )
      speechAudioFocusHeld = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
      speechAudioFocusHeld
    } catch (_: Exception) {
      false
    }
  }

  private fun abandonSpeechAudioFocus() {
    if (!speechAudioFocusHeld) return
    speechAudioFocusHeld = false
    try {
      val manager = ctx.getSystemService(android.content.Context.AUDIO_SERVICE) as AudioManager
      manager.abandonAudioFocus(speechAudioFocusListener)
    } catch (_: Exception) {
    }
  }

  /* ------------------------------- TTS -------------------------------- */

  @ReactMethod
  fun speak(text: String, rate: Double, utteranceId: String) {
    if (!ttsReady) {
      // Report the failure first: the end event settles the utterance as
      // finished, and JS would then treat the silence as a spoken answer.
      emitError(
          "Text-to-speech is not ready on this phone. Settings › Text-to-speech to fix it.",
          "tts",
          id = utteranceId,
      )
      // Also end it, so the UI does not stay in the "stop" state waiting for
      // an end that will never come.
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
      return
    }
    if (text.isBlank()) {
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
      return
    }
    // Best effort: with a video or call already playing, focus can be refused.
    // Speaking anyway beats an "audio busy" error that looks like no answer.
    requestSpeechAudioFocus()
    queuedUtterances.clear()
    queuedUtterances.add(utteranceId)
    activeUtterance = utteranceId
    tts?.setSpeechRate(rate.toFloat())
    val queued = tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
    if (queued == TextToSpeech.ERROR) {
      // Say it instead of playing silence: the engine accepted the call and
      // then refused, which would otherwise leave the UI waiting forever.
      queuedUtterances.remove(utteranceId)
      activeUtterance = null
      abandonSpeechAudioFocus()
      emitError(
          "The voice engine could not speak. Open Settings › Text-to-speech to fix it.",
          "tts",
          id = utteranceId,
      )
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
    }
  }

  /**
   * Queue one more sentence behind whatever is speaking (QUEUE_ADD). The engine
   * starts it the instant the previous one ends, so there is no gap while JS
   * hears "finished" and sends the next sentence.
   */
  @ReactMethod
  fun speakAdd(text: String, rate: Double, utteranceId: String) {
    if (!ttsReady) {
      emitError(
          "Text-to-speech is not ready on this phone. Settings › Text-to-speech to fix it.",
          "tts",
          id = utteranceId,
      )
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
      return
    }
    if (text.isBlank()) {
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
      return
    }
    requestSpeechAudioFocus()
    queuedUtterances.add(utteranceId)
    tts?.setSpeechRate(rate.toFloat())
    val queued = tts?.speak(text, TextToSpeech.QUEUE_ADD, null, utteranceId)
    if (queued == TextToSpeech.ERROR) {
      queuedUtterances.remove(utteranceId)
      emitError(
          "The voice engine could not speak. Open Settings › Text-to-speech to fix it.",
          "tts",
          id = utteranceId,
      )
      emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
    }
  }

  @ReactMethod
  fun stopSpeaking() {
    val id = activeUtterance
    queuedUtterances.clear()
    activeUtterance = null
    tts?.stop()
    abandonSpeechAudioFocus()
    if (id != null) emit("AmitVoiceSpeakingEnd", idBundle(id))
  }

  /* --------------------------- on-device neural TTS --------------------- */

  private fun stopMedia() {
    main.removeCallbacks(progressTicker)
    val activePlayer = player
    if (activePlayer != null) {
      try { activePlayer.stop() } catch (_: Exception) {}
      try { activePlayer.release() } catch (_: Exception) {}
      player = null
      abandonSpeechAudioFocus()
    }
  }

  /**
   * Playback position, so the transcript on screen can follow the voice word
   * by word. Emitted on its own event (the generic emit() coerces numbers to
   * strings) and only while the player is alive.
   */
  private val progressTicker = object : Runnable {
    override fun run() {
      val mp = player ?: return
      val id = cloudUtterance ?: return
      val duration = try { mp.duration } catch (_: Exception) { -1 }
      if (duration <= 0) {
        main.postDelayed(this, 150L)
        return
      }
      val position = try { mp.currentPosition } catch (_: Exception) { 0 }
      if (ctx.hasActiveReactInstance()) {
        val map = Arguments.createMap()
        map.putString("id", id)
        map.putDouble("position", position.toDouble())
        map.putDouble("duration", duration.toDouble())
        ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("AmitVoiceProgress", map)
      }
      main.postDelayed(this, 150L)
    }
  }

  @ReactMethod
  fun stopCloud() {
    // Invalidate in-flight preparation as well as files already waiting to play.
    // A worker finishing after Stop must never resurrect an old sentence.
    localAudioGeneration.incrementAndGet()
    preparedLocalAudio.values.forEach { runCatching { it.file.delete() } }
    preparedLocalAudio.clear()
    main.post {
      // Only report an end when something was actually playing. Emitting on an
      // idle player used to cancel the state of a *different* speech that had
      // just been started.
      val id = cloudUtterance
      cloudUtterance = null
      stopMedia()
      if (id != null) emit("AmitVoiceSpeakingEnd", idBundle(id))
    }
  }

  /**
   * A worker for offline synthesis. Audio priority keeps the CPU scheduler from
   * parking inference behind UI and network work, which showed up as a voice that
   * is sometimes quick and sometimes seconds late on the same sentence.
   */
  private fun synthThread(block: () -> Unit) {
    Thread {
      runCatching { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO) }
      block()
    }.start()
  }

  /**
   * Load an offline voice ahead of time (see LocalTts.preload). Runs at
   * background priority and resolves true when the voice is ready.
   */
  @ReactMethod
  fun preloadLocal(engine: String, promise: com.facebook.react.bridge.Promise) {
    Thread {
      runCatching { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND) }
      try {
        LocalTts.preload(ctx, engine)
        promise.resolve(true)
      } catch (e: Throwable) {
        promise.reject("localtts_preload_$engine", e.message ?: "voice preload failed", e)
      }
    }.start()
  }

  /**
   * Synthesize the next offline sentence while the current WAV is playing.
   * The sherpa engine is only used after the previous synthesis has returned;
   * playback itself is MediaPlayer and does not touch the engine.
   */
  @ReactMethod
  fun prepareLocal(
      text: String,
      engine: String,
      voiceId: Int,
      speed: Double,
      promise: com.facebook.react.bridge.Promise,
  ) {
    val generation = localAudioGeneration.get()
    val preparationId = UUID.randomUUID().toString()
    synthThread {
      var out: java.io.File? = null
      try {
        val audio = LocalTts.generate(ctx, engine, text, voiceId, speed.toFloat())
        if (audio.samples.isEmpty()) throw IllegalStateException("the voice produced no audio")
        out = java.io.File(ctx.cacheDir, "tts_prepared_${preparationId}.wav")
        LocalTts.writeWav(out, audio.samples, audio.sampleRate)
        if (localAudioGeneration.get() != generation) {
          out.delete()
          promise.reject("localtts_cancelled", "Speech preparation was cancelled")
          return@synthThread
        }
        preparedLocalAudio[preparationId] = PreparedLocalAudio(out, generation)
        promise.resolve(preparationId)
      } catch (e: Throwable) {
        out?.delete()
        promise.reject("localtts_prepare_${engine}", e.message ?: "voice preparation failed", e)
      }
    }
  }

  /** Play a previously synthesized chunk without repeating CPU-heavy inference. */
  @ReactMethod
  fun speakPreparedLocal(
      preparationId: String,
      utteranceId: String,
      promise: com.facebook.react.bridge.Promise,
  ) {
    val prepared = preparedLocalAudio.remove(preparationId)
    if (prepared == null) {
      promise.reject("localtts_prepared_missing", "Prepared speech is no longer available")
      return
    }
    main.post {
      if (prepared.generation != localAudioGeneration.get()) {
        prepared.file.delete()
        promise.reject("localtts_cancelled", "Prepared speech was cancelled")
        return@post
      }
      cloudUtterance = utteranceId
      playFile(prepared.file, utteranceId, promise)
    }
  }

  @ReactMethod
  fun discardPreparedLocal(preparationId: String) {
    preparedLocalAudio.remove(preparationId)?.file?.let { runCatching { it.delete() } }
  }

  /**
   * Short reusable phrases can be synthesized once and kept as WAV files in
   * filesDir/clips. Playing one is a MediaPlayer start (tens of ms); making it
   * fresh meant loading the 60 MB Hindi model and running inference after the
   * wake word, a few seconds in which the mic was still closed.
   * Resolves with the file path. Also loads the engine, so the first real
   * answer does not pay for that either.
   */
  @ReactMethod
  fun cacheLocalClip(
      text: String,
      engine: String,
      voiceId: Int,
      speed: Double,
      promise: com.facebook.react.bridge.Promise,
  ) {
    synthThread {
      try {
        val key = java.security.MessageDigest.getInstance("SHA-1")
            .digest("v1|$engine|$voiceId|$speed|$text".toByteArray())
            .joinToString("") { "%02x".format(it) }
        val dir = java.io.File(ctx.filesDir, "clips").apply { mkdirs() }
        val f = java.io.File(dir, "$key.wav")
        if (!f.exists() || f.length() < 100) {
          val audio = LocalTts.generate(ctx, engine, text, voiceId, speed.toFloat())
          if (audio.samples.isEmpty()) throw IllegalStateException("the voice produced no audio")
          val tmp = java.io.File(dir, "$key.tmp")
          LocalTts.writeWav(tmp, audio.samples, audio.sampleRate)
          if (!tmp.renameTo(f)) throw IllegalStateException("could not save the clip")
        }
        promise.resolve(f.absolutePath)
      } catch (e: Throwable) {
        promise.reject("localtts_clip_${engine}", e.message ?: "clip failed", e)
      }
    }
  }

  /** Play a clip from cacheLocalClip. The file is kept for next time. */
  @ReactMethod
  fun playClip(path: String, utteranceId: String, promise: com.facebook.react.bridge.Promise) {
    main.post {
      val dir = java.io.File(ctx.filesDir, "clips").canonicalFile
      val f = java.io.File(path).canonicalFile
      if (f.parentFile != dir || !f.exists()) {
        promise.reject("localtts_clip_missing", "The saved phrase is missing")
        return@post
      }
      cloudUtterance = utteranceId
      playFile(f, utteranceId, promise, keep = true)
    }
  }

  private fun playFile(
      file: java.io.File,
      utteranceId: String,
      promise: com.facebook.react.bridge.Promise,
      keep: Boolean = false,
  ) {
    try {
      stopMedia()
      val mp = MediaPlayer()
      mp.setDataSource(file.absolutePath)
      mp.setOnCompletionListener {
        main.removeCallbacks(progressTicker)
        it.release()
        if (player === it) player = null
        abandonSpeechAudioFocus()
        if (!keep) file.delete()
        if (cloudUtterance == utteranceId) {
          cloudUtterance = null
          emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
        }
      }
      mp.prepare()
      // Best effort, as for device TTS: play even if focus is refused.
      requestSpeechAudioFocus()
      mp.start()
      player = mp
      // Edge-TTS clips end in silence; finish early so the next sentence starts sooner.
      if (file.name.startsWith("server-") && mp.duration > 1500) {
        main.postDelayed({
          if (player === mp && cloudUtterance == utteranceId) {
            main.removeCallbacks(progressTicker)
            player = null
            mp.release()
            abandonSpeechAudioFocus()
            cloudUtterance = null
            emit("AmitVoiceSpeakingEnd", idBundle(utteranceId))
          }
        }, (mp.duration - 450).toLong())
      }
      main.removeCallbacks(progressTicker)
      main.post(progressTicker)
      emit("AmitVoiceSpeakingStart", idBundle(utteranceId))
      promise.resolve(true)
    } catch (e: Exception) {
      abandonSpeechAudioFocus()
      if (!keep) file.delete()
      if (cloudUtterance == utteranceId) cloudUtterance = null
      promise.reject("localtts_playback", e)
    }
  }

  /**
   * Synthesize and play with one of the bundled offline engines (piper/kitten).
   *
   * Synthesis is CPU-heavy, so it runs on a worker thread and only the finished
   * WAV goes back to the main thread for MediaPlayer. Event ids match the
   * device-TTS path, so the speaker button behaves the same either way.
   */
  @ReactMethod
  fun speakLocal(
      text: String,
      engine: String,
      voiceId: Int,
      speed: Double,
      utteranceId: String,
      promise: com.facebook.react.bridge.Promise,
  ) {
    main.post {
      stopMedia()
      cloudUtterance = utteranceId
    }

    synthThread {
      try {
        val audio = LocalTts.generate(ctx, engine, text, voiceId, speed.toFloat())
        if (audio.samples.isEmpty()) {
          throw IllegalStateException("the voice produced no audio")
        }
        val out = java.io.File(ctx.cacheDir, "tts_${System.currentTimeMillis()}.wav")
        LocalTts.writeWav(out, audio.samples, audio.sampleRate)
        main.post { playFile(out, utteranceId, promise) }
      } catch (e: Throwable) {
        if (cloudUtterance == utteranceId) cloudUtterance = null
        promise.reject("localtts_${engine}", e.message ?: "voice synthesis failed", e)
      }
    }
  }


  /* ------------------------- settings storage --------------------------- */

  /**
   * Plain SharedPreferences, used as the source of truth for settings.
   *
   * AsyncStorage (v3) on Android sits behind an encrypted keychain; if the
   * Keystore entry is lost the whole key/value store comes back empty and the
   * app silently falls back to defaults. SharedPreferences has no such layer.
   */
  private fun prefs() =
      ctx.getSharedPreferences("amitai", android.content.Context.MODE_PRIVATE)

  @ReactMethod
  fun saveJson(key: String, value: String, promise: com.facebook.react.bridge.Promise) {
    try {
      prefs().edit().putString(key, value).commit()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("prefs_write", e)
    }
  }

  @ReactMethod
  fun loadJson(key: String, promise: com.facebook.react.bridge.Promise) {
    try {
      promise.resolve(prefs().getString(key, null))
    } catch (e: Exception) {
      promise.resolve(null)
    }
  }

  /* ---------------------- Keystore-backed secrets --------------------- */

  private fun securePrefs() =
      ctx.getSharedPreferences("amitai_secure_v1", android.content.Context.MODE_PRIVATE)

  private fun secureStorageKey(): java.security.Key {
    val alias = "com.amit.ai.telegram.storage.v1"
    val keyStore = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    val existing = keyStore.getKey(alias, null) as? javax.crypto.SecretKey
    if (existing != null) return existing
    val generator = javax.crypto.KeyGenerator.getInstance(
        android.security.keystore.KeyProperties.KEY_ALGORITHM_AES,
        "AndroidKeyStore"
    )
    val spec = android.security.keystore.KeyGenParameterSpec.Builder(
        alias,
        android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or
            android.security.keystore.KeyProperties.PURPOSE_DECRYPT
    ).setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true)
      .build()
    generator.init(spec)
    return generator.generateKey()
  }

  private fun encryptSecureValue(value: String): String {
    val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, secureStorageKey())
    val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val packed = cipher.iv + encrypted
    return "v1:" + android.util.Base64.encodeToString(packed, android.util.Base64.NO_WRAP)
  }

  private fun decryptSecureValue(value: String): String {
    if (!value.startsWith("v1:")) throw IllegalStateException("Unsupported secure storage format")
    val packed = android.util.Base64.decode(value.substring(3), android.util.Base64.NO_WRAP)
    if (packed.size <= 12) throw IllegalStateException("Encrypted secure value is truncated")
    val iv = packed.copyOfRange(0, 12)
    val ciphertext = packed.copyOfRange(12, packed.size)
    val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(
        javax.crypto.Cipher.DECRYPT_MODE,
        secureStorageKey(),
        javax.crypto.spec.GCMParameterSpec(128, iv)
    )
    return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
  }

  @ReactMethod
  fun saveSecureJson(key: String, value: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val encrypted = if (value.isEmpty()) null else encryptSecureValue(value)
      val ok = securePrefs().edit().putString(key, encrypted).commit()
      if (!ok) throw IllegalStateException("Secure storage write was not committed")
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("secure_prefs_write", e)
    }
  }

  @ReactMethod
  fun loadSecureJson(key: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val encrypted = securePrefs().getString(key, null)
      promise.resolve(if (encrypted.isNullOrEmpty()) null else decryptSecureValue(encrypted))
    } catch (e: Exception) {
      promise.reject("secure_prefs_read", e)
    }
  }

  /* ----------------------------- clipboard ------------------------------ */

  @ReactMethod
  fun setClipboard(text: String, promise: com.facebook.react.bridge.Promise) {
    try {
      val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE)
          as android.content.ClipboardManager
      cm.setPrimaryClip(android.content.ClipData.newPlainText("AmitAI", text))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("clipboard_failed", e)
    }
  }

  @ReactMethod
  fun getClipboard(promise: com.facebook.react.bridge.Promise) {
    try {
      val cm = ctx.getSystemService(android.content.Context.CLIPBOARD_SERVICE)
          as android.content.ClipboardManager
      val clip = cm.primaryClip
      val text = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(ctx).toString() else ""
      promise.resolve(text)
    } catch (e: Exception) {
      promise.resolve("")
    }
  }

  @ReactMethod
  fun isSpeaking(promise: com.facebook.react.bridge.Promise) {
    promise.resolve(ttsReady && tts?.isSpeaking == true)
  }

  /* ------------------------------- STT -------------------------------- */

  /**
   * Each explicit listening request owns one session. Every recognizer instance
   * also gets a generation number, so callbacks from a destroyed/replaced
   * SpeechRecognizer cannot affect the current session.
   */
  private fun isCurrentStt(sessionId: Long, generation: Long): Boolean =
      sttSessionActive && sessionId == sttSessionId &&
          generation == sttRecognizerGeneration

  /**
   * Early end of speech. Google's recogniser often waits 1-2 s of silence before it
   * delivers the final text, and ignores the silence hints below. When the live
   * partial text has not changed for [EARLY_END_MS], the user has stopped talking:
   * ask the recogniser to finish now (its normal final result follows). The timer
   * restarts on every new partial, so a mid-sentence pause longer than that is the
   * only case it can cut early.
   */
  private var sttEarlyEnd: Runnable? = null

  /** Newest partial text of the current session; sent as the final the moment speech ends. */
  private var sttLastPartial: String = ""

  private fun removeEarlyEnd() {
    val pending = sttEarlyEnd
    if (pending != null) main.removeCallbacks(pending)
    sttEarlyEnd = null
  }

  private fun scheduleEarlyEnd(sessionId: Long, generation: Long, text: String) {
    removeEarlyEnd()
    val words = text.trim().split(Regex("\\s+")).size
    val delay = if (words >= 3) EARLY_END_MS else EARLY_END_SHORT_MS
    val r = Runnable {
      sttEarlyEnd = null
      if (!isCurrentStt(sessionId, generation) || sttStopRequested) return@Runnable
      // Not sttStopRequested: that flag means "discard", and this result is wanted.
      val said = sttLastPartial.trim()
      if (said.isEmpty()) {
        runCatching { recognizer?.stopListening() }
        return@Runnable
      }
      // Do not wait another 200-500 ms for Google's own final result: the partial
      // has been stable for the whole early-end window, so hand it over now as the
      // final. Ending the session first makes the recogniser's late result (if any)
      // be ignored, so the question is never asked twice.
      finishSttSession(sessionId, generation)
      runCatching { recognizer?.cancel() }
      emitText(said, true)
      emit("AmitVoiceEnd", null)
    }
    sttEarlyEnd = r
    main.postDelayed(r, delay)
  }

  private fun removeSttRetry() {
    val pending = sttRetryRunnable
    if (pending != null) main.removeCallbacks(pending)
    sttRetryRunnable = null
  }

  private fun destroyRecognizer() {
    removeEarlyEnd()
    // Invalidate callbacks immediately, including callbacks already queued by Android.
    sttRecognizerGeneration++
    val old = recognizer
    recognizer = null
    if (old != null) {
      runCatching { old.cancel() }
      runCatching { old.destroy() }
    }
  }

  private fun createRecognizer(sessionId: Long): Boolean {
    if (!SpeechRecognizer.isRecognitionAvailable(ctx)) return false
    var created: SpeechRecognizer? = null
    return try {
      val instance = SpeechRecognizer.createSpeechRecognizer(ctx)
      created = instance
      sttRecognizerGeneration++
      instance.setRecognitionListener(createRecognitionListener(sessionId, sttRecognizerGeneration))
      recognizer = instance
      true
    } catch (_: Exception) {
      runCatching { created?.destroy() }
      recognizer = null
      false
    }
  }

  private fun createRecognitionListener(sessionId: Long, generation: Long) =
      object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
          // Do not reset the retry budget here: a recognizer can become ready
          // and immediately fail again, which otherwise creates an endless loop.
        }
        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}

        override fun onError(error: Int) {
          if (!isCurrentStt(sessionId, generation)) return
          if (isTransient(error)) {
            retryOrFail(sessionId, generation, null, error)
            return
          }
          finishSttSession(sessionId, generation)
          val msg = when (error) {
            SpeechRecognizer.ERROR_NO_MATCH -> "No speech detected"
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Timed out waiting for speech"
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission denied"
            SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                "Recognizer needs a network connection"
            else -> "Voice input failed - tap to retry"
          }
          emitError(msg, "stt", error)
          emit("AmitVoiceEnd", null)
        }

        override fun onResults(results: Bundle?) {
          if (!isCurrentStt(sessionId, generation)) return
          val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
              ?.firstOrNull().orEmpty()
          // stopListening() is also used by Pause/Mute; discard that final
          // transcript so a pause cannot accidentally submit a half sentence.
          val discardResult = sttStopRequested
          finishSttSession(sessionId, generation)
          if (!discardResult && text.isNotEmpty()) emitText(text, true)
          emit("AmitVoiceEnd", null)
        }

        override fun onPartialResults(partialResults: Bundle?) {
          if (!isCurrentStt(sessionId, generation)) return
          val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
              ?.firstOrNull().orEmpty()
          if (text.isNotEmpty()) {
            sttLastPartial = text
            emitText(text, false)
            scheduleEarlyEnd(sessionId, generation, text)
          }
        }

        override fun onEvent(eventType: Int, params: Bundle?) {}
      }

  private fun finishSttSession(sessionId: Long, generation: Long) {
    if (!isCurrentStt(sessionId, generation)) return
    sttSessionActive = false
    sttStopRequested = false
    sttRetryCount = 0
    removeSttRetry()
    removeEarlyEnd()
    MicGate.sttActive = false
  }

  @ReactMethod
  fun startListening() {
    main.post {
      // A second start replaces the old session instead of overlapping it.
      removeSttRetry()
      // Reuse only the initial warm-up instance. Every later conversation gets
      // a fresh recognizer so callbacks cannot leak across completed sessions.
      if (sttSessionActive || sttSessionId > 0L) destroyRecognizer()
      sttSessionId++
      sttLastPartial = ""
      sttSessionActive = true
      sttStopRequested = false
      sttRetryCount = 0
      MicGate.sttActive = true

      if (recognizer == null) {
        if (!createRecognizer(sttSessionId)) {
          finishSttSession(sttSessionId, sttRecognizerGeneration)
          emitError("No speech recognizer on this device", "stt")
          emit("AmitVoiceEnd", null)
          return@post
        }
      } else {
        recognizer?.setRecognitionListener(
            createRecognitionListener(sttSessionId, sttRecognizerGeneration)
        )
      }
      listenInternal(sttSessionId)
    }
  }

  /** Pre-bind Google's recogniser so the first tap does not pay startup cost. */
  @ReactMethod
  fun warmUp() {
    main.post {
      if (recognizer == null) createRecognizer(0L)
    }
  }

  private fun listenInternal(sessionId: Long) {
    if (!sttSessionActive || sessionId != sttSessionId) return
    if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
      finishSttSession(sessionId, sttRecognizerGeneration)
      emitError("No speech recognizer on this device", "stt")
      emit("AmitVoiceEnd", null)
      return
    }

    if (recognizer == null && !createRecognizer(sessionId)) {
      finishSttSession(sessionId, sttRecognizerGeneration)
      emitError("Could not initialize speech recognizer", "stt")
      emit("AmitVoiceEnd", null)
      return
    }

    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
      putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
      // Keep Hindi as the legacy/default locale. Android 14+ speech services can
      // automatically detect and switch among installed Hindi, Marathi and
      // Indian-English models without replacing SpeechRecognizer or its audio path.
      putExtra(RecognizerIntent.EXTRA_LANGUAGE, "hi-IN")
      if (android.os.Build.VERSION.SDK_INT >= 34) {
        putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_DETECTION, true)
        putExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH, RecognizerIntent.LANGUAGE_SWITCH_BALANCED)
        putStringArrayListExtra(
            RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES,
            arrayListOf("hi-IN", "mr-IN", "en-IN"),
        )
      }
      putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
      putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 700L)
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 400L)
      putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 500L)
    }

    try {
      recognizer?.startListening(intent)
    } catch (e: Exception) {
      retryOrFail(sessionId, sttRecognizerGeneration,
          e.message ?: "Could not start listening", SpeechRecognizer.ERROR_AUDIO)
    }
  }

  /**
   * Android can report BUSY/CLIENT while the previous audio session is being
   * released. Replace the recognizer before retrying and invalidate callbacks
   * from the failed instance. Transient failures retry for the whole active
   * voice session with a capped delay; explicit stop/mute ends the loop.
   */
  private fun isTransient(code: Int): Boolean =
      code == SpeechRecognizer.ERROR_CLIENT ||
          code == SpeechRecognizer.ERROR_AUDIO ||
          code == SpeechRecognizer.ERROR_RECOGNIZER_BUSY

  private fun retryOrFail(
      sessionId: Long,
      generation: Long,
      msg: String?,
      code: Int,
  ) {
    if (!isCurrentStt(sessionId, generation)) return
    if (isTransient(code) && !sttStopRequested && sttSessionActive) {
      sttRetryCount = (sttRetryCount + 1).coerceAtMost(1000)
      val attempt = sttRetryCount
      removeSttRetry()
      destroyRecognizer()
      // No fixed retry-count ceiling: brief audio-focus/busy failures must not
      // terminate an active voice session. Backoff stays capped to avoid churn.
      val delayMs = (350L * (1L shl (attempt - 1).coerceAtMost(3))).coerceAtMost(2800L)
      val retry = Runnable {
        sttRetryRunnable = null
        if (!sttSessionActive || sessionId != sttSessionId || sttStopRequested) return@Runnable
        if (!createRecognizer(sessionId)) {
          retryOrFail(sessionId, sttRecognizerGeneration,
              "Could not reinitialize speech recognizer", SpeechRecognizer.ERROR_AUDIO)
          return@Runnable
        }
        listenInternal(sessionId)
      }
      sttRetryRunnable = retry
      main.postDelayed(retry, delayMs)
      return
    }

    finishSttSession(sessionId, generation)
    emitError(msg ?: "Microphone is busy - tap to retry", "stt", code)
    emit("AmitVoiceEnd", null)
  }

  /** Ask Android to finish the current utterance and deliver its final result. */
  @ReactMethod
  fun stopListening() {
    main.post {
      if (!sttSessionActive) {
        MicGate.sttActive = false
        removeSttRetry()
        return@post
      }
      sttStopRequested = true
      removeSttRetry()
      removeEarlyEnd()
      if (recognizer == null) {
        val session = sttSessionId
        val generation = sttRecognizerGeneration
        finishSttSession(session, generation)
        emit("AmitVoiceEnd", null)
        return@post
      }
      try {
        recognizer?.stopListening()
      } catch (_: Exception) {
        val session = sttSessionId
        val generation = sttRecognizerGeneration
        finishSttSession(session, generation)
        emit("AmitVoiceEnd", null)
      }
    }
  }

  /** Cancel means discard the utterance; no final transcript is emitted. */
  @ReactMethod
  fun cancelListening() {
    main.post {
      sttSessionId++
      sttSessionActive = false
      sttStopRequested = false
      sttRetryCount = 0
      removeSttRetry()
      MicGate.sttActive = false
      destroyRecognizer()
    }
  }

  override fun invalidate() {
    main.post {
      sttSessionId++
      sttSessionActive = false
      sttStopRequested = false
      removeSttRetry()
      MicGate.sttActive = false
      destroyRecognizer()
      stopMedia()
      tts?.stop()
      tts?.shutdown()
      tts = null
      ttsReady = false
    }
    super.invalidate()
  }

}
