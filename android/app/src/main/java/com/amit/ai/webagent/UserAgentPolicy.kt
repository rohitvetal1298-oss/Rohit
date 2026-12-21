package com.amit.ai.webagent

/**
 * The headless WebView used to announce a made-up "Pixel 8, Chrome/124" browser. Its real engine is a different Chrome version, and
 * bot checks (Cloudflare etc.) compare the two, then answer "enable JavaScript". So the User-Agent is now the phone's REAL WebView
 * one, with only the two tokens that mark an embedded WebView removed ("; wv" and "Version/x.y"). Pure Kotlin (JVM-testable).
 */
object UserAgentPolicy {
    private val WV = Regex(";\\s*wv\\b")
    private val VERSION = Regex("\\s*Version/\\d+(\\.\\d+)*")

    /** [deviceDefault] = `WebSettings.getDefaultUserAgent()`; anything that does not look like Chrome falls back to [fallback]. */
    fun clean(deviceDefault: String?, fallback: String): String {
        val ua = deviceDefault?.trim().orEmpty()
        if (ua.isEmpty() || !ua.contains("Chrome/")) return fallback
        return ua.replace(WV, "").replace(VERSION, "").replace(Regex("\\s{2,}"), " ").trim()
    }
}
