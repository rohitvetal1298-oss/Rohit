package com.amit.ai.webagent

import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebView

/**
 * Module 7.6 - zero-trust, ephemeral web session.
 * Every third-party web task starts and ends with no cookies / DOM storage / cache left over from another site.
 *
 * Two states must NOT be wiped, because the task is not really over yet:
 *  - [WebAgentResult.NeedsApkConfirmation]: the approved APK download later reuses the page session's cookies;
 *    that download (executeApprovedApk) wipes when it finishes.
 *  - [WebAgentResult.NeedsUserInput]: the user is solving a CAPTCHA / login, and the resumed task needs that session.
 */
object EphemeralSession {
    /** Pure rule (unit-testable): may the session be wiped after a task that ended with [r]? null = crashed / cancelled -> wipe. */
    fun shouldWipeAfter(r: WebAgentResult?): Boolean = when (r) {
        is WebAgentResult.NeedsApkConfirmation, is WebAgentResult.NeedsUserInput -> false
        else -> true
    }

    /** Hosts (bare, e.g. `example.com`) whose login cookies survive a wipe. Set by [AutonomousWebAgent] from the saved logins. */
    @Volatile var keepHostsProvider: (() -> List<String>)? = null

    /** True only while the user is solving a CAPTCHA / login: the resumed task must find that session intact. */
    @Volatile private var keepForResume = false

    /** Start of a normal task: clean slate, unless this task is the resume of a CAPTCHA / login pause. */
    fun beginTask(log: (String) -> Unit = {}) {
        if (keepForResume) { keepForResume = false; return }
        wipe(null, log)
    }

    /** End of a normal task. */
    fun endTask(r: WebAgentResult?) { keepForResume = r is WebAgentResult.NeedsUserInput }

    /** Best effort, never throws. Cookie/storage/cache calls are made on the main thread. [view] may be null. */
    fun wipe(view: WebView?, log: (String) -> Unit = {}) {
        val run = Runnable {
            // Stay logged in: cookies of websites with a saved login are put back right after the wipe; every other site is wiped.
            val cm = try { CookieManager.getInstance() } catch (_: Throwable) { null }
            val keep: List<Pair<String, List<Pair<String, String>>>> = try {
                (keepHostsProvider?.invoke() ?: emptyList()).mapNotNull { h ->
                    val c = SessionKeeper.merge(SessionKeeper.parse(cm?.getCookie("https://$h")), SessionKeeper.parse(cm?.getCookie("https://www.$h")))
                    if (c.isEmpty()) null else h to c
                }
            } catch (_: Throwable) { emptyList() }
            try {
                cm?.removeAllCookies { _ ->
                    try { keep.forEach { (h, cs) -> cs.forEach { (n, v) -> cm.setCookie("https://$h", SessionKeeper.setCookieLine(h, n, v)) } }; cm.flush() } catch (_: Throwable) {}
                }
                cm?.flush()
            } catch (_: Throwable) {}
            try { WebStorage.getInstance().deleteAllData() } catch (_: Throwable) {}
            try { view?.clearCache(true) } catch (_: Throwable) {}
            try { log("[JarvisSovereign] Ephemeral | cookies, DOM storage and cache wiped" + (if (keep.isNotEmpty()) " (kept the login session of ${keep.size} saved site(s))" else "")) } catch (_: Throwable) {}
        }
        if (Looper.myLooper() == Looper.getMainLooper()) run.run() else Handler(Looper.getMainLooper()).post(run)
    }
}
