package com.amit.ai.webagent

import java.net.URI
import java.util.Locale

/**
 * Decides what to do with a popup window the page tries to open (window.open / target="_blank").
 *  - A real link is SWAPPED into the active WebView, so cookies and task state stay in one session.
 *  - Empty popups, non-web schemes, the same popup again and again, and bursts of popups (ad-popup loops) are DROPPED.
 * Pure Kotlin, JVM-tested. [isRedirectLoop] covers the main-frame ping-pong case in shouldOverrideUrlLoading.
 */
class PopupPolicy(
    private val now: () -> Long = { System.currentTimeMillis() },
    private val windowMs: Long = 8_000L,
    private val maxInWindow: Int = 3,
    private val maxSameUrl: Int = 2,
) {
    sealed class Decision {
        data class Swap(val url: String) : Decision()
        data class Drop(val why: String) : Decision()
    }

    private val recent = ArrayDeque<Pair<Long, String>>()

    @Synchronized fun decide(url: String?): Decision {
        val u = url?.trim().orEmpty()
        if (u.isEmpty() || u.equals("about:blank", ignoreCase = true)) return Decision.Drop("empty popup")
        val scheme = try { URI(u).scheme?.lowercase(Locale.ROOT) } catch (_: Exception) { null }
        if (scheme != "http" && scheme != "https") return Decision.Drop("non-web scheme (${scheme ?: "none"})")
        val t = now()
        while (recent.isNotEmpty() && t - recent.first().first > windowMs) recent.removeFirst()
        val norm = DownloadIndex.normalizeUrl(u)
        if (recent.count { it.second == norm } >= maxSameUrl) return Decision.Drop("same popup repeated (loop)")
        if (recent.size >= maxInWindow) return Decision.Drop("popup flood (${recent.size} in ${windowMs / 1000}s)")
        recent.addLast(t to norm)
        return Decision.Swap(u)
    }

    companion object {
        /** True when [url] already appears [maxVisits] times in the visited chain: a redirect ping-pong, not a real page. */
        fun isRedirectLoop(url: String, chain: List<String>, maxVisits: Int = 3): Boolean {
            val n = DownloadIndex.normalizeUrl(url)
            return chain.count { DownloadIndex.normalizeUrl(it) == n } >= maxVisits
        }
    }
}
