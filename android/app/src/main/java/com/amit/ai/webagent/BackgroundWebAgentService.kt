package com.amit.ai.webagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Build
import android.os.IBinder
import android.util.Log

/**
 * Foreground host (dataSync) for the Autonomous Web Agent. It keeps the process unfrozen while the offscreen
 * WebView works, and carries the ongoing low-priority "Step N/10" card with a Stop button.
 * The WebView itself is owned by [AutonomousWebAgent]; this service only holds the notification.
 */
class BackgroundWebAgentService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() { super.onCreate(); instance = this }

    override fun onDestroy() { if (instance === this) instance = null; super.onDestroy() }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            AutonomousWebAgent.cancel()
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            val n = buildNotification(intent?.getStringExtra(EXTRA_STATUS) ?: "Jarvis Web Agent: starting…")
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            else startForeground(ID, n)
        } catch (e: Throwable) {
            Log.w(TAG, "foreground start refused", e)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun updateNotification(text: String) {
        try { getSystemService(NotificationManager::class.java).notify(ID, buildNotification(text)) }
        catch (e: Throwable) { Log.w(TAG, "notification update failed: ${e.message}") }
    }

    private fun buildNotification(text: String): Notification {
        val stop = PendingIntent.getService(
            this, 0, Intent(this, BackgroundWebAgentService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder =
            if (Build.VERSION.SDK_INT >= 26) {
                getSystemService(NotificationManager::class.java).createNotificationChannel(
                    NotificationChannel(CHANNEL, "Web Agent", NotificationManager.IMPORTANCE_LOW))
                Notification.Builder(this, CHANNEL)
            } else {
                @Suppress("DEPRECATION") Notification.Builder(this).setPriority(Notification.PRIORITY_LOW)
            }
        return builder
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(
                Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel), "Stop", stop).build())
            .build()
    }

    companion object {
        const val TAG = "JarvisWebAgent"
        const val ACTION_STOP = "com.amit.ai.webagent.STOP"
        const val EXTRA_STATUS = "status"
        private const val CHANNEL = "amit_web_agent"
        private const val ID = 4720
        @Volatile private var instance: BackgroundWebAgentService? = null

        /** Starts the foreground card. If Android refuses (app fully in background), the agent still runs without it. */
        fun start(context: Context, status: String) {
            try {
                val i = Intent(context, BackgroundWebAgentService::class.java).putExtra(EXTRA_STATUS, status)
                if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i) else context.startService(i)
            } catch (e: Throwable) {
                Log.w(TAG, "could not start foreground service: ${e.message}")
            }
        }

        fun stop(context: Context) {
            try { context.stopService(Intent(context, BackgroundWebAgentService::class.java)) } catch (_: Throwable) {}
        }

        fun setStatus(text: String) { instance?.updateNotification(text) }
    }
}
