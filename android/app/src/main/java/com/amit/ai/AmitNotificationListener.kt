package com.amit.ai

import android.app.Notification
import android.content.ComponentName
import android.os.Build
import android.os.Bundle
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification

/**
 * Reads the notifications other apps post (WhatsApp, SMS, banking, mail …) and
 * keeps the recent ones in [NotificationStore] so the assistant can summarise
 * them or find an OTP when asked.
 *
 * Android only runs this after the user turns on "Notification access" for the
 * app in system settings, and the user can turn it off there at any time.
 * It only reads: it never dismisses, replies to or changes a notification.
 */
class AmitNotificationListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        try {
            if (sbn == null) return
            if (!NotificationStore.capture(this)) return
            val pkg = sbn.packageName ?: return
            if (pkg == packageName) return
            val n = sbn.notification ?: return
            // Group headers repeat their children; ongoing ones are calls, music, timers.
            if ((n.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
            if ((n.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
            val cat = n.category
            if (cat == Notification.CATEGORY_TRANSPORT ||
                cat == Notification.CATEGORY_PROGRESS ||
                cat == Notification.CATEGORY_SERVICE ||
                cat == Notification.CATEGORY_SYSTEM ||
                cat == Notification.CATEGORY_CALL
            ) return

            val ex = n.extras ?: return
            val title = ex.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
            var text = (ex.getCharSequence(Notification.EXTRA_BIG_TEXT)
                ?: ex.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()

            // Chat apps (WhatsApp, Telegram …): the newest message is the one that just arrived.
            @Suppress("DEPRECATION")
            val msgs = ex.getParcelableArray(Notification.EXTRA_MESSAGES)
            if (msgs != null && msgs.isNotEmpty()) {
                val last = msgs[msgs.size - 1] as? Bundle
                val body = last?.getCharSequence("text")?.toString()?.trim().orEmpty()
                val sender = last?.getCharSequence("sender")?.toString()?.trim().orEmpty()
                if (body.isNotEmpty()) {
                    text = if (sender.isNotEmpty() && sender != title) "$sender: $body" else body
                }
            }
            if (title.isEmpty() && text.isEmpty()) return

            NotificationStore.add(
                this,
                pkg,
                labelOf(pkg),
                title.take(200),
                text.take(1500),
                if (sbn.postTime > 0) sbn.postTime else System.currentTimeMillis()
            )
            if (AssistantBus.LINK_RE.containsMatchIn(text)) AssistantBus.emitMission("notification", "$title $text", pkg)
        } catch (_: Throwable) {
            // never let a strange notification take the listener down
        }
    }

    private fun labelOf(pkg: String): String =
        try {
            val pm = packageManager
            pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
        } catch (_: Throwable) {
            pkg
        }

    override fun onListenerDisconnected() {
        super.onListenerDisconnected()
        // Android may unbind the listener (memory, app update): ask to be bound again.
        if (Build.VERSION.SDK_INT >= 24) {
            try {
                requestRebind(ComponentName(this, AmitNotificationListener::class.java))
            } catch (_: Throwable) {
            }
        }
    }
}
