package com.amit.ai.webagent

/** How a human handoff ended. [UNSUPPORTED] = the hands cannot show a live page to the user (tests, no WebView). */
enum class HandoffOutcome { RESUMED, CANCELLED, TIMED_OUT, UNSUPPORTED }

/** Pure rules for the CAPTCHA / login handoff (no Android classes, unit-testable). */
object HandoffPolicy {
    /** At most this many pauses per task; after that the task ends with NeedsUserInput as before. */
    const val MAX_HANDOFFS = 2
    /** How long the paused task waits for the user to tap Done / Resume. */
    const val TIMEOUT_MS = 5 * 60_000L
    /** The line spoken to the user when verification appears. */
    const val VOICE_LINE = "Sir, verification aa gaya hai, tap karke complete karein"

    fun hostOf(url: String): String = DomainPlaybook.hostOf(url).ifBlank { "website" }

    /** "captcha" / "verify you are human" / "cloudflare" -> verification, otherwise a login or other wall. */
    fun kindOf(reason: String): String {
        val r = reason.lowercase()
        return when {
            Regex("captcha|verify|human|cloudflare|turnstile|robot").containsMatchIn(r) -> "verification"
            Regex("login|log in|sign in|sign-in|password|otp|account").containsMatchIn(r) -> "login"
            else -> "action"
        }
    }

    /** Title + text for the notification and the overlay banner. */
    fun title(reason: String, url: String): String = when (kindOf(reason)) {
        "verification" -> "Verification needed on ${hostOf(url)}"
        "login" -> "Login needed on ${hostOf(url)}"
        else -> "Your help is needed on ${hostOf(url)}"
    }

    /** The page after the user resumed may still contain the (solved) captcha widget; do not ask again on the same host. */
    fun captchaStillBlocks(clearedHost: String?, state: DistilledPageState): Boolean =
        state.possibleCaptcha && (clearedHost.isNullOrBlank() || DomainPlaybook.hostOf(state.url) != clearedHost)
}
