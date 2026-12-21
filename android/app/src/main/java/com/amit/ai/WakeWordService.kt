package com.amit.ai

import android.app.ActivityOptions

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.BatteryManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import org.json.JSONObject
import org.vosk.Model
import org.vosk.Recognizer
import java.io.File

/**
 * Always-listening "Hey Jarvis" wake-word service.
 *
 * Vosk runs fully offline on a 40 MB model the app downloads once. A small
 * grammar means the recogniser only has to detect the configured "Hey Jarvis" phrase, which
 * keeps CPU (and battery) far below general speech recognition.
 *
 * Audio is never stored or uploaded — samples go into the recogniser and are
 * dropped. The service respects the user's listening policy and yields the
 * microphone whenever AmitAI is on screen or Google's recogniser is running
 * (see MicGate), so tapping the mic in the app always works.
 */
class WakeWordService : Service() {

    companion object {
        private const val TAG = "AmitWake"
        private const val CHANNEL = "amit_wake"
        private const val NOTIF_ID = 4711
        const val ACTION_START = "com.amit.ai.WAKE_START"
        const val ACTION_STOP = "com.amit.ai.WAKE_STOP"
        const val ACTION_RELOAD = "com.amit.ai.WAKE_RELOAD"

        private const val RESUME_CHANNEL = "amit_wake_resume"
        private const val RESUME_NOTIF_ID = 4712

        private const val LAUNCH_CHANNEL = "amit_wake_launch"
        const val LAUNCH_NOTIF_ID = 4714

        /** Drops the full-screen "incoming call" card once the activity is really on screen. */
        fun cancelLaunchNotice(ctx: Context) {
            try {
                (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                    .cancel(LAUNCH_NOTIF_ID)
            } catch (_: Throwable) {
            }
        }

        @Volatile
        var running = false
            private set

        /**
         * True when Android restarted the service by itself (START_STICKY, no
         * intent). Since Android 12/14 a microphone foreground service that was
         * not started while the app was on screen is either refused or hears only
         * silence, so such an instance looks alive but never wakes. The app
         * replaces it with a fresh one as soon as it is opened (ensureRunning).
         */
        @Volatile
        var backgroundStart = false
            private set

        /**
         * Called from the visible activity, the one place Android lets a
         * microphone service start properly. Brings the listener back after an
         * update, reboot or process kill without the user touching the switch.
         */
        fun ensureRunning(ctx: Context) {
            try {
                (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                    .cancel(RESUME_NOTIF_ID)
                if (!AssistantPrefs.wakeEnabled(ctx) || !AssistantPrefs.modelReady(ctx)) return
                if (ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) !=
                    android.content.pm.PackageManager.PERMISSION_GRANTED
                ) return
                if (running && !backgroundStart) return
                if (running) ctx.stopService(Intent(ctx, WakeWordService::class.java))
                val i = Intent(ctx, WakeWordService::class.java).setAction(ACTION_START)
                if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
            } catch (e: Throwable) {
                Log.w(TAG, "ensureRunning failed", e)
            }
        }

        /** A visible notice: the listener could not restart from the background, tap to resume. */
        fun postResumeNotice(ctx: Context) {
            try {
                if (!AssistantPrefs.wakeEnabled(ctx)) return
                val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(RESUME_CHANNEL) == null) {
                    nm.createNotificationChannel(
                        NotificationChannel(RESUME_CHANNEL, "Wake word needs a tap", NotificationManager.IMPORTANCE_DEFAULT)
                    )
                }
                val open = Intent(ctx, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
                val pi = PendingIntent.getActivity(
                    ctx, 2, open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                val b = if (Build.VERSION.SDK_INT >= 26) {
                    Notification.Builder(ctx, RESUME_CHANNEL)
                } else {
                    @Suppress("DEPRECATION")
                    Notification.Builder(ctx)
                }
                nm.notify(
                    RESUME_NOTIF_ID,
                    b.setContentTitle("प्रथम")
                        .setContentText("Tap to turn “Hey Jarvis” back on")
                        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                        .setContentIntent(pi)
                        .setAutoCancel(true)
                        .build()
                )
            } catch (_: Throwable) {
            }
        }
    }

    private var thread: Thread? = null
    @Volatile private var active = false

    private var model: Model? = null
    private var recognizer: Recognizer? = null
    // Second grammar for "hold" mode: only "Jarvis", to end a "ruko".
    private var holdRecognizer: Recognizer? = null
    @Volatile private var holdSince = 0L
    private var record: AudioRecord? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var lastWake = 0L
    // Charging/screen state changes arrive as broadcasts; re-reading it on every
    // audio buffer cost needless binder calls, so it is cached for a second.
    @Volatile private var policyDirty = true

    private val powerReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            policyDirty = true
            AssistantBus.emit("AmitAssistantState", "listening", listeningNow().toString())
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        backgroundStart = false
        createChannel()
        registerReceiver(powerReceiver, IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
        })
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AmitAI:WakeWord").apply {
            setReferenceCounted(false)
            acquire()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // null intent = Android restarted us on its own, i.e. from the background
        if (intent == null) backgroundStart = true
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_RELOAD -> {
                stopLoop()
                if (!tryForeground()) return START_NOT_STICKY
                startLoop()
                return START_STICKY
            }
        }

        if (!tryForeground()) return START_NOT_STICKY
        if (thread == null || thread?.isAlive != true) startLoop()
        return START_STICKY
    }

    /** Android refuses a microphone service started from the background; say so instead of dying silently. */
    private fun tryForeground(): Boolean {
        return try {
            startForegroundCompat("Say “Hey Jarvis”")
            true
        } catch (e: Throwable) {
            Log.w(TAG, "foreground start refused", e)
            postResumeNotice(this)
            stopSelf()
            false
        }
    }

    private fun startForegroundCompat(text: String) {
        val n = buildNotification(text)
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, n)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL, "Wake word", NotificationManager.IMPORTANCE_LOW).apply {
                        description = "Keeps “Hey Jarvis” listening in the background"
                        setShowBadge(false)
                    }
                )
            }
        }
    }

    private fun buildNotification(text: String): Notification {
        val open = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("amit_voice", true)
        }
        val pi = PendingIntent.getActivity(
            this, 0, open,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val stop = PendingIntent.getService(
            this, 1,
            Intent(this, WakeWordService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val b = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        return b.setContentTitle("प्रथम")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(pi)
            .setOngoing(true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Stop", stop)
            .build()
    }

    private fun updateNotification(text: String) {
        try {
            (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .notify(NOTIF_ID, buildNotification(text))
        } catch (_: Throwable) {
        }
    }

    /* ------------------------------ policies ------------------------------ */

    private fun isCharging(): Boolean {
        val i = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return false
        val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL
    }

    private fun isScreenOn(): Boolean =
        (getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive

    private fun listeningNow(): Boolean {
        val policy = AssistantPrefs.policy(this)
        return when (policy) {
            AssistantPrefs.POLICY_ALWAYS -> true
            AssistantPrefs.POLICY_APP_ONLY -> false
            else -> isCharging() || !isScreenOn()
        }
    }

    /* ------------------------------- engine ------------------------------- */

    private fun startLoop() {
        if (!AssistantPrefs.modelReady(this)) {
            Log.w(TAG, "model missing at ${AssistantPrefs.modelDir(this)}")
            AssistantBus.emit("AmitAssistantError", "message", "Wake-word model is not downloaded yet.")
            updateNotification("Model missing — open प्रथम to download it")
            return
        }
        active = true
        thread = Thread({ runLoop() }, "amit-wake").apply { isDaemon = true; start() }
    }

    private fun stopLoop() {
        active = false
        try {
            thread?.join(1500)
        } catch (_: Throwable) {
        }
        thread = null
        releaseAudio()
    }

    private fun releaseAudio() {
        try {
            record?.stop()
        } catch (_: Throwable) {
        }
        try {
            record?.release()
        } catch (_: Throwable) {
        }
        record = null
        try {
            recognizer?.close()
        } catch (_: Throwable) {
        }
        recognizer = null
        try {
            holdRecognizer?.close()
        } catch (_: Throwable) {
        }
        holdRecognizer = null
        try {
            model?.close()
        } catch (_: Throwable) {
        }
        model = null
    }

    private fun runLoop() {
        try {
            val path = AssistantPrefs.modelDir(this).absolutePath
            model = Model(path)
            recognizer = Recognizer(model, 16000.0f, "[\"hey jarvis\", \"[unk]\"]")
            recognizer?.setWords(true) // per-word confidence for WakeGate
            // The small English model has no Hindi words, so the hold phrase is
            // just the name. Anything else heard in hold is ignored ([unk]).
            holdRecognizer = Recognizer(
                model, 16000.0f,
                "[\"jarvis\", \"hey jarvis\", \"ok jarvis\", \"hello jarvis\", \"[unk]\"]"
            ).also { it.setWords(true) }
            val gate = WakeGate()

            val min = AudioRecord.getMinBufferSize(
                16000,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            val bufSize = maxOf(min, 6400)
            val rec = AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                16000,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufSize * 2
            )
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                AssistantBus.emit("AmitAssistantError", "message", "Microphone is busy — close other recorder apps.")
                rec.release()
                stopSelf()
                return
            }
            record = rec

            val buf = ShortArray(bufSize / 2)
            var recording = false
            var wasListening = false
            var wasHold = false

            // Battery: Vosk only decodes while somebody is actually making sound.
            // The last two quiet buffers are kept so the first syllable of
            // "Hey Jarvis" is still heard when the gate opens.
            val vad = SpeechGate()
            val ring = Array(2) { ShortArray(buf.size) }
            val ringLen = IntArray(2)
            var ringNext = 0
            var ringCount = 0
            var cachedPolicy = false
            var policyAt = 0L

            // A finished utterance from the recogniser: wake if it is the phrase and clears the gate.
            fun handleResult(json: String, rec2: Recognizer) {
                if (MicGate.holdListen) {
                    handleHoldResult(json)
                    gate.resetPeak(0.0)
                    return
                }
                val normalized = JSONObject(json).optString("text", "")
                    .trim().lowercase().replace(Regex("\\s+"), " ")
                if (gate.isWakePhrase(json)) {
                    val sens = AssistantPrefs.wakeSensitivity(this)
                    if (gate.accepts(sens, json)) {
                        AssistantPrefs.lastWakeNote = "Woke on “Hey Jarvis”"
                        onWake(normalized)
                    } else {
                        val why = gate.explain(sens, json)
                        AssistantPrefs.lastWakeNote = "Heard “Hey Jarvis” but ignored: $why"
                        Log.i(TAG, "wake ignored: $why ${gate.debug()} sens=$sens")
                    }
                } else if (normalized.contains("jarvis")) {
                    AssistantPrefs.lastWakeNote = "Heard “$normalized”: the wake phrase is “Hey Jarvis”"
                }
                gate.resetPeak(0.0)
            }

            while (active) {
                // MicGate wins over the policy: when the app is on screen the
                // user needs the mic for Google STT, so Vosk lets go of it.
                val nowMs = SystemClock.elapsedRealtime()
                if (policyDirty || nowMs - policyAt > 1000) {
                    policyDirty = false
                    policyAt = nowMs
                    cachedPolicy = listeningNow()
                }
                // Hold ("ruko"): Vosk takes the mic whatever the policy or the open
                // call says, because the call's own recogniser has let go of it.
                val hold = MicGate.holdListen
                val listen = hold || (cachedPolicy && !MicGate.blocked)

                if (listen != wasListening) {
                    wasListening = listen
                    if (listen) {
                        try {
                            rec.startRecording()
                            recording = true
                            recognizer?.reset()
                            vad.reset()
                            ringCount = 0
                        } catch (e: Throwable) {
                            Log.w(TAG, "startRecording failed", e)
                        }
                    } else {
                        try {
                            if (recording) rec.stop()
                        } catch (_: Throwable) {
                        }
                        recording = false
                    }
                    AssistantBus.emit("AmitAssistantState", "listening", listen.toString())
                    updateNotification(
                        when {
                            listen -> "Say “Hey Jarvis”"
                            MicGate.appVisible -> "Paused while प्रथम is open"
                            MicGate.sttActive -> "Paused while listening to you"
                            else -> "Paused (policy) — tap to open"
                        }
                    )
                }

                if (hold != wasHold) {
                    wasHold = hold
                    if (hold) holdSince = nowMs
                    // Different grammar from here on: start every utterance clean.
                    recognizer?.reset()
                    holdRecognizer?.reset()
                    vad.reset()
                    ringCount = 0
                    gate.resetPeak(0.0)
                    updateNotification(
                        when {
                            hold -> "On hold — say “Jarvis” to continue"
                            cachedPolicy && !MicGate.blocked -> "Say “Hey Jarvis”"
                            else -> "Paused while a call is active"
                        }
                    )
                }

                if (!listen) {
                    SystemClock.sleep(250)
                    continue
                }

                if (!recording) {
                    // The mic can still be held by the recogniser that is letting
                    // go of it (hold just started): try again instead of staying deaf.
                    SystemClock.sleep(300)
                    try {
                        rec.startRecording()
                        recording = true
                        recognizer?.reset()
                        holdRecognizer?.reset()
                        vad.reset()
                        ringCount = 0
                    } catch (e: Throwable) {
                        Log.w(TAG, "startRecording retry failed", e)
                    }
                    continue
                }

                val n = rec.read(buf, 0, buf.size)
                if (n <= 0) continue
                val rec2 = (if (hold) holdRecognizer else recognizer) ?: break
                val level = WakeGate.rms(buf, n)
                gate.feed(level)

                if (!vad.update(level, gate.floorLevel())) {
                    // Quiet room: skip the expensive decoder, remember this buffer.
                    System.arraycopy(buf, 0, ring[ringNext], 0, n)
                    ringLen[ringNext] = n
                    ringNext = (ringNext + 1) % ring.size
                    if (ringCount < ring.size) ringCount++
                    gate.resetPeak(level)
                    continue
                }

                if (vad.opened) {
                    rec2.reset()
                    // oldest buffer first
                    val start = (ringNext - ringCount + ring.size) % ring.size
                    for (k in 0 until ringCount) {
                        val idx = (start + k) % ring.size
                        rec2.acceptWaveForm(ring[idx], ringLen[idx])
                    }
                    ringCount = 0
                }

                if (rec2.acceptWaveForm(buf, n)) {
                    // Only a FINISHED utterance can wake the app. Partial guesses
                    // used to fire on any TV sentence that began like the phrase.
                    handleResult(rec2.getResult(), rec2)
                } else if (level < gate.floorLevel() * 1.5 &&
                    JSONObject(rec2.getPartialResult()).optString("partial", "").isEmpty()
                ) {
                    // Real silence between phrases. Not when the buffer is loud: the
                    // recogniser lags the audio, so its partial is still empty while
                    // the first syllables are being said, and resetting then threw
                    // away the loudest part of the phrase (the "too quiet" misses).
                    gate.resetPeak(level)
                }

                if (vad.closed) {
                    // The tail of silence is over: flush whatever the recogniser
                    // still holds, then start the next utterance clean.
                    handleResult(rec2.getFinalResult(), rec2)
                    rec2.reset()
                }
            }
        } catch (e: Throwable) {
            Log.e(TAG, "wake loop failed", e)
            AssistantBus.emit("AmitAssistantError", "message", e.message ?: "Wake word stopped")
        } finally {
            releaseAudio()
        }
    }

    /** In hold: a finished utterance containing "Jarvis" ends the hold. */
    private fun handleHoldResult(json: String) {
        val words = try {
            JSONObject(json).optJSONArray("result")
        } catch (_: Throwable) {
            null
        } ?: return
        var heardName = false
        for (i in 0 until words.length()) {
            val w = words.optJSONObject(i) ?: continue
            if (w.optString("word") == "jarvis" && w.optDouble("conf", 0.0) >= 0.6) heardName = true
        }
        if (!heardName) return
        // The tail of the "ruko" sentence itself may still be in the air.
        if (SystemClock.elapsedRealtime() - holdSince < 1500) return
        Log.i(TAG, "hold released by voice")
        MicGate.holdListen = false
        try {
            val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            if (Build.VERSION.SDK_INT >= 26) {
                v.vibrate(VibrationEffect.createOneShot(40, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                v.vibrate(40)
            }
        } catch (_: Throwable) {
        }
        AssistantBus.emit("AmitHoldResume", "phrase", "jarvis")
    }

    private fun onWake(heard: String) {
        val now = SystemClock.elapsedRealtime()
        if (now - lastWake < 4000) return
        lastWake = now
        Log.i(TAG, "wake: $heard")

        try {
            val v = getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
            if (Build.VERSION.SDK_INT >= 26) {
                v.vibrate(VibrationEffect.createOneShot(60, VibrationEffect.DEFAULT_AMPLITUDE))
            } else {
                @Suppress("DEPRECATION")
                v.vibrate(60)
            }
        } catch (_: Throwable) {
        }

        updateNotification("Opening प्रथम…")
        // Remember the wake so JS can pick it up even if it misses the event.
        // No JS event here: it would open Voice mode while the activity is still
        // hidden or locked, and the mic service would be refused. MainActivity
        // tells JS once it is actually on screen (onResume).
        AssistantBus.markWake()

        // NOTE: the call card (VoiceCallService) is deliberately NOT started here.
        // Started from the background it showed "live mode active" while the
        // screen never opened and the mic was silent. Voice mode starts it itself
        // (startVoiceCall) once the activity is visible, which is the only moment
        // Android grants the microphone to a new foreground service.
        val open = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("amit_voice", true)
        }

        // 1) The reliable route over the lock screen / from the background: a
        //    full-screen-intent notification, exactly what a phone call uses.
        postLaunchNotice(open)

        // 2) Direct launch for when Android allows it (overlay permission, app visible).
        try {
            startActivity(open, ActivityOptions.makeCustomAnimation(this, 0, 0).toBundle())
        } catch (e: Throwable) {
            Log.w(TAG, "could not open activity", e)
        }
    }

    /**
     * Since Android 10 a service cannot just startActivity() from the background
     * (it is dropped silently), and on a locked phone it never could. A
     * high-priority CATEGORY_CALL notification with a full-screen intent is the
     * supported way: it wakes the screen and shows the activity over the lock
     * screen. If the permission is off, it still appears as a heads-up you can tap.
     */
    private fun postLaunchNotice(open: Intent) {
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(LAUNCH_CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(LAUNCH_CHANNEL, "Hey Jarvis opens Voice mode", NotificationManager.IMPORTANCE_HIGH).apply {
                        description = "Opens Voice mode over the lock screen when you say “Hey Jarvis”"
                        setShowBadge(false)
                        setSound(null, null)
                        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    }
                )
            }
            val pi = PendingIntent.getActivity(
                this, 5, open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val b = if (Build.VERSION.SDK_INT >= 26) {
                Notification.Builder(this, LAUNCH_CHANNEL)
            } else {
                @Suppress("DEPRECATION")
                Notification.Builder(this)
            }
            b.setContentTitle("प्रथम")
                .setContentText("Opening Voice mode…")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(pi)
                .setFullScreenIntent(pi, true)
                .setAutoCancel(true)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
            if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(20_000L)
            nm.notify(LAUNCH_NOTIF_ID, b.build())
        } catch (e: Throwable) {
            Log.w(TAG, "could not post launch notice", e)
        }
    }

    override fun onDestroy() {
        active = false
        running = false
        MicGate.holdListen = false
        try {
            unregisterReceiver(powerReceiver)
        } catch (_: Throwable) {
        }
        releaseAudio()
        try {
            wakeLock?.release()
        } catch (_: Throwable) {
        }
        wakeLock = null
        AssistantBus.emit("AmitAssistantState", "listening", "false")
        super.onDestroy()
    }
}
