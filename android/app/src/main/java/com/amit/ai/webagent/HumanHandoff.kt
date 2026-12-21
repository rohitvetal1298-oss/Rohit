package com.amit.ai.webagent

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import android.view.ViewGroup
import android.webkit.WebView
import kotlinx.coroutines.CompletableDeferred

/**
 * Human handoff: when a CAPTCHA / login wall blocks the task, the SAME live WebView (cookies, DOM, task state) is
 * moved into [WebHandoffActivity], a translucent overlay. The user taps through, presses "Done / Resume", the view is
 * moved back and the task continues in the background. The page is never reloaded, so nothing is lost.
 * Everything here runs on the main thread.
 */
object HumanHandoff {
    const val TAG = "JarvisWebAgent"
    private const val CHANNEL = "amit_web_agent_handoff"
    private const val NOTIF_ID = 4721

    @Volatile var current: Session? = null
        private set

    /** Set by the React Native module: lets JS speak the "verification aa gaya hai" line. (reason, url) */
    @Volatile var listener: ((String, String) -> Unit)? = null

    class Session(
        val webView: WebView,
        val reason: String,
        val url: String,
        val done: CompletableDeferred<HandoffOutcome>,
        private val onAttach: (WebView) -> Unit,
        private val onDetach: (WebView) -> Unit,
    ) {
        private var attached = false

        /** Moves the live WebView into [container]. */
        fun attachTo(container: ViewGroup, activity: Context) {
            if (attached) detach()
            (webView.parent as? ViewGroup)?.removeView(webView)
            (webView.context as? android.content.MutableContextWrapper)?.baseContext = activity
            onAttach(webView)
            container.addView(webView, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            attached = true
        }

        /** Takes the WebView back out of any parent and restores the headless settings. Safe to call twice. */
        fun detach() {
            if (!attached) return
            attached = false
            try { (webView.parent as? ViewGroup)?.removeView(webView) } catch (_: Throwable) {}
            try { onDetach(webView) } catch (e: Throwable) { Log.w(TAG, "handoff detach: ${e.message}") }
        }
    }

    /** Shows the overlay (directly when the app is in front) and ALWAYS posts a high-priority notification that opens it. */
    fun open(ctx: Context, s: Session) {
        current = s
        Log.i(TAG, "[JarvisWebAgent] Handoff | overlay requested | ${s.reason} | ${s.url}")
        notifyUser(ctx, s)
        try {
            ctx.startActivity(Intent(ctx, WebHandoffActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Throwable) {
            Log.i(TAG, "[JarvisWebAgent] Handoff | direct launch refused (${e.message}); the notification opens it")
        }
        try { listener?.invoke(s.reason, s.url) } catch (_: Throwable) {}
    }

    /** Ends the handoff: view back to the engine, overlay and notification gone. Idempotent. */
    fun close(ctx: Context, s: Session) {
        s.detach()
        if (current === s) current = null
        WebHandoffActivity.finishIfOpen()
        try { ctx.getSystemService(NotificationManager::class.java).cancel(NOTIF_ID) } catch (_: Throwable) {}
    }

    private fun notifyUser(ctx: Context, s: Session) {
        try {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            if (Build.VERSION.SDK_INT >= 26)
                nm.createNotificationChannel(NotificationChannel(CHANNEL, "Web agent needs you", NotificationManager.IMPORTANCE_HIGH))
            val pi = PendingIntent.getActivity(ctx, 0,
                Intent(ctx, WebHandoffActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(ctx, CHANNEL)
                    else @Suppress("DEPRECATION") Notification.Builder(ctx).setPriority(Notification.PRIORITY_HIGH)
            nm.notify(NOTIF_ID, b.setSmallIcon(android.R.drawable.ic_dialog_alert)
                .setContentTitle(HandoffPolicy.title(s.reason, s.url))
                .setContentText("Tap to complete it, then press Done / Resume.")
                .setContentIntent(pi).setFullScreenIntent(pi, true).setAutoCancel(false).setOngoing(true).build())
        } catch (e: Throwable) { Log.w(TAG, "handoff notification failed: ${e.message}") }
    }
}

/** Translucent overlay that hosts the live WebView while the user solves the CAPTCHA / logs in. */
class WebHandoffActivity : Activity() {
    private var session: HumanHandoff.Session? = null

    override fun onCreate(savedInstanceState: android.os.Bundle?) {
        super.onCreate(savedInstanceState)
        instance = this
        val s = HumanHandoff.current
        if (s == null) { finish(); return }
        session = s
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        val dp = resources.displayMetrics.density
        fun px(n: Int) = (n * dp).toInt()

        val root = android.widget.LinearLayout(this).apply {
            orientation = android.widget.LinearLayout.VERTICAL
            setBackgroundColor(0xCC000000.toInt())                       // translucent dim
            setPadding(px(12), px(36), px(12), px(12))
        }
        root.addView(android.widget.TextView(this).apply {
            text = HandoffPolicy.title(s.reason, s.url) + "\n" + s.reason.take(160)
            setTextColor(0xFFFFFFFF.toInt()); textSize = 15f; setPadding(px(4), 0, px(4), px(8))
        })
        val holder = android.widget.FrameLayout(this).apply { setBackgroundColor(0xFFFFFFFF.toInt()) }
        root.addView(holder, android.widget.LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val row = android.widget.LinearLayout(this).apply { orientation = android.widget.LinearLayout.HORIZONTAL; setPadding(0, px(10), 0, 0) }
        row.addView(android.widget.Button(this).apply {
            text = "Cancel task"; setOnClickListener { finishWith(HandoffOutcome.CANCELLED) }
        }, android.widget.LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        row.addView(android.widget.Button(this).apply {
            text = "Done / Resume"; setOnClickListener { finishWith(HandoffOutcome.RESUMED) }
        }, android.widget.LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1.4f))
        root.addView(row)
        setContentView(root)
        s.attachTo(holder, this)
    }

    private fun finishWith(outcome: HandoffOutcome) {
        val s = session
        s?.detach()                                   // view goes back before the task is told to continue
        s?.done?.complete(outcome)
        finish()
    }

    // Back only hides the overlay; the task keeps waiting and the notification re-opens it.
    override fun onDestroy() {
        session?.detach()
        if (instance === this) instance = null
        super.onDestroy()
    }

    companion object {
        @Volatile private var instance: WebHandoffActivity? = null
        fun finishIfOpen() { try { instance?.finish() } catch (_: Throwable) {} }
    }
}
