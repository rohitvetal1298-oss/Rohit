package com.amit.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log

/**
 * Keeps Voice mode alive when the user leaves the app, like a phone call.
 *
 * Voice mode itself (listen, ask, speak) runs in JavaScript. Android only lets
 * a background app use the microphone while it owns a foreground service of
 * type "microphone", and it must be started while the app is on screen. This
 * service is that: it does no audio work, it just holds the process and the
 * mic permission open and shows the ongoing call card with End and Mute.
 *
 * The buttons send their action to JS through AssistantBus, where VoiceMode
 * handles it (the same code as tapping the orb or the red button).
 */
class VoiceCallService : Service() {

    companion object {
        private const val TAG = "AmitCall"
        private const val CHANNEL = "amit_call"
        private const val NOTIF_ID = 4713
        const val ACTION_START = "com.amit.ai.CALL_START"
        const val ACTION_STOP = "com.amit.ai.CALL_STOP"
        const val ACTION_END = "com.amit.ai.CALL_END"
        const val ACTION_MUTE = "com.amit.ai.CALL_MUTE"

        @Volatile
        var running = false
            private set

        fun start(ctx: Context) {
            val i = Intent(ctx, VoiceCallService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            try {
                ctx.stopService(Intent(ctx, VoiceCallService::class.java))
            } catch (_: Throwable) {
            }
        }
    }

    private var muted = false
    private var startedAt = 0L
    private var callWakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                // Idempotent: the wake word starts the call natively and Voice mode
                // asks again from JS; keep the first timer and mute state.
                if (!running) {
                    muted = false
                    startedAt = System.currentTimeMillis()
                }
                running = true
                MicGate.callActive = true
                acquireCallWakeLock()
                try {
                    if (Build.VERSION.SDK_INT >= 29) {
                        startForeground(
                            NOTIF_ID,
                            buildNotification(),
                            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or
                                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                        )
                    } else {
                        startForeground(NOTIF_ID, buildNotification())
                    }
                } catch (e: Throwable) {
                    Log.w(TAG, "foreground start refused", e)
                    // Do not leave a false-positive running flag: JS checks this
                    // after the service has had time to enter foreground state.
                    running = false
                    MicGate.callActive = false
                    releaseCallWakeLock()
                    stopSelf()
                    return START_NOT_STICKY
                }
                // Without a running headless task React Native freezes JS timers
                // in the background, and Voice mode (a loop of timers) goes deaf.
                try {
                    startService(Intent(this, CallKeepAliveService::class.java))
                } catch (e: Throwable) {
                    Log.w(TAG, "keep-alive task refused", e)
                }
            }
            ACTION_END -> {
                AssistantBus.emit("AmitVoiceCallAction", "action", "end")
                stopSelf()
            }
            ACTION_MUTE -> {
                muted = !muted
                AssistantBus.emit("AmitVoiceCallAction", "action", if (muted) "mute" else "unmute")
                try {
                    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                        .notify(NOTIF_ID, buildNotification())
                } catch (_: Throwable) {
                }
            }
            else -> {
                // ACTION_STOP, or a restart by Android with no intent: a call must not outlive its app.
                stopSelf()
                return START_NOT_STICKY
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        MicGate.callActive = false
        MicGate.holdListen = false
        releaseCallWakeLock()
        try {
            stopService(Intent(this, CallKeepAliveService::class.java))
        } catch (_: Throwable) {
        }
        super.onDestroy()
    }

    /**
     * Keep the CPU awake while the user-initiated voice call is active.
     *
     * The foreground service keeps the process eligible for background mic
     * use; this partial wake lock prevents screen-off sleep from suspending
     * the JS listen/think/speak loop or cutting off native TTS playback.
     * The timeout is a final safety net matching the keep-alive task limit.
     */
    private fun acquireCallWakeLock() {
        try {
            if (callWakeLock?.isHeld == true) return
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            callWakeLock = power.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "AmitAI:VoiceCall"
            ).apply {
                setReferenceCounted(false)
                acquire(6L * 60L * 60L * 1000L)
            }
        } catch (e: Throwable) {
            Log.w(TAG, "could not acquire voice-call wake lock", e)
        }
    }

    private fun releaseCallWakeLock() {
        try {
            callWakeLock?.let { if (it.isHeld) it.release() }
        } catch (e: Throwable) {
            Log.w(TAG, "could not release voice-call wake lock", e)
        } finally {
            callWakeLock = null
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            if (nm.getNotificationChannel(CHANNEL) == null) {
                nm.createNotificationChannel(
                    NotificationChannel(CHANNEL, "Voice call", NotificationManager.IMPORTANCE_LOW).apply {
                        description = "Shown while Voice mode keeps running in the background"
                        setShowBadge(false)
                    }
                )
            }
        }
    }

    private fun actionIntent(action: String, code: Int): PendingIntent =
        PendingIntent.getService(
            this, code,
            Intent(this, VoiceCallService::class.java).setAction(action),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

    private fun buildNotification(): Notification {
        createChannel()
        val open = PendingIntent.getActivity(
            this, 3,
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val endPi = actionIntent(ACTION_END, 10)
        val mutePi = actionIntent(ACTION_MUTE, 11)

        val b = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }
        b.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(open)
            .setOngoing(true)
            .setWhen(startedAt)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setCategory(Notification.CATEGORY_CALL)

        val muteLabel = if (muted) "Unmute" else "Mute"
        val muteAction = Notification.Action.Builder(
            android.R.drawable.ic_lock_silent_mode, muteLabel, mutePi
        ).build()

        if (Build.VERSION.SDK_INT >= 31) {
            val me = Person.Builder().setName("प्रथम").setImportant(true).build()
            b.setStyle(Notification.CallStyle.forOngoingCall(me, endPi))
                .setContentText(if (muted) "Voice call · muted" else "Voice call")
                .addAction(muteAction)
        } else {
            b.setContentTitle("प्रथम")
                .setContentText(if (muted) "Voice call · muted" else "Voice call")
                .addAction(
                    Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "End call", endPi
                    ).build()
                )
                .addAction(muteAction)
        }
        return b.build()
    }
}
