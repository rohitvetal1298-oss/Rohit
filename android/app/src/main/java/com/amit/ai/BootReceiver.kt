package com.amit.ai

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Brings the wake-word listener and bubble back after a reboot or app update. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED &&
            action != "android.intent.action.QUICKBOOT_POWERON"
        ) return

        // Android 12+/14 refuses to start a microphone foreground service from
        // here (and it was failing silently). Ask for one tap instead; opening
        // the app restarts the listener properly (WakeWordService.ensureRunning).
        WakeWordService.postResumeNotice(context)
        if (AssistantPrefs.bubbleEnabled(context)) {
            try {
                context.startService(Intent(context, BubbleService::class.java))
            } catch (_: Throwable) {
            }
        }

        if (AssistantPrefs.mcpServiceEnabled(context)) {
            try {
                McpService.startService(context)
            } catch (_: Throwable) {
            }
        }

        // Every AlarmManager alarm is wiped by a reboot (and by an app update).
        // Rebuild them from the stored list; repeating jobs move to their next
        // slot instead of firing yesterday's time at boot.
        try {
            AmitSchedulerModule.rescheduleAll(context)
        } catch (_: Throwable) {
        }
    }
}
