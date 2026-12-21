package com.amit.ai

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.util.Log
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Foreground service that keeps a chat reply (web search, page reading) running
 * after the app is left. It stops itself when the JS task resolves.
 */
class ResearchService : HeadlessJsTaskService() {
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, notification(intent), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(ID, notification(intent))
            }
        } catch (e: Throwable) {
            Log.w("ResearchService", "foreground start refused", e)
            stopSelf()
            return START_NOT_STICKY
        }
        super.onStartCommand(intent, flags, startId)
        return START_NOT_STICKY
    }

    // A normal reply is done within an hour; an overnight upload passes a longer limit (EXTRA_TIMEOUT_MS).
    override fun getTaskConfig(intent: Intent?) =
        HeadlessJsTaskConfig(
            "AmitResearch", Arguments.createMap(),
            intent?.getLongExtra(EXTRA_TIMEOUT_MS, 60L * 60 * 1000) ?: (60L * 60 * 1000), true)

    private fun notification(intent: Intent?): Notification {
        val title = intent?.getStringExtra(EXTRA_TITLE) ?: "रिसर्च चल रही है"
        val builder =
            if (Build.VERSION.SDK_INT >= 26) {
                getSystemService(NotificationManager::class.java).createNotificationChannel(
                    NotificationChannel(CHANNEL, "Research", NotificationManager.IMPORTANCE_LOW))
                Notification.Builder(this, CHANNEL)
            } else {
                @Suppress("DEPRECATION") Notification.Builder(this)
            }
        return builder
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(title)
            .setOngoing(true)
            .build()
    }

    companion object {
        const val EXTRA_TIMEOUT_MS = "timeoutMs"
        const val EXTRA_TITLE = "title"
        private const val CHANNEL = "amit_research"
        private const val ID = 4711
    }
}
