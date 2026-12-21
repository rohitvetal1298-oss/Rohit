package com.amit.ai.automation

import java.util.Locale

/**
 * Pure, cheap gate for visual-memory writes.
 * Only the narrow Skip-Ad workflow is learnable; generic taps have no declared
 * expected outcome and therefore cannot train this memory.
 */
object VerifiedLearningPolicy {
    private fun normalized(value: String): String =
        value.lowercase(Locale.ROOT).replace(Regex("\\s+"), " ").trim()

    fun isSkipAdLabel(label: String): Boolean = normalized(label) in setOf(
        "skip", "skip ad", "skip ads", "skip this ad", "स्किप", "स्किप करें",
        "विज्ञापन छोड़ें", "विज्ञापन स्किप करें", "छोड़ें",
    )

    /** Labels that indicate an advertisement context, excluding the Skip control itself. */
    fun isAdContextMarkerLabel(label: String): Boolean {
        val value = normalized(label)
        return value.contains("advertisement") || value.startsWith("sponsored") ||
            value == "ad" || value.startsWith("ad ·") || value.startsWith("ad ") ||
            value.contains("paid promotion") || value.contains("promoted")
    }

    /** Any Skip-like control can be confused with a requested Skip Ad action. */
    fun isSkipLikeLabel(label: String): Boolean {
        val value = normalized(label)
        return value.startsWith("skip") || value.startsWith("स्किप") || value.startsWith("छोड़")
    }

    /** A visible Skip control is an ad-state marker, but not proof of ad context. */
    fun isAdUiMarkerLabel(label: String): Boolean =
        isSkipLikeLabel(label) || isAdContextMarkerLabel(label)

    /** Back is unsafe when an ad context or any Skip-like control is visible. */
    fun shouldBlockBack(visibleLabels: List<String>): Boolean =
        visibleLabels.any { isSkipLikeLabel(it) || isAdContextMarkerLabel(it) }

    /** Bare Skip is ambiguous (e.g. Skip intro); require independent ad context. */
    fun requiresAdContext(label: String): Boolean =
        normalized(label) in setOf("skip", "स्किप", "छोड़ें")

    /** A Skip Ad action is successful only when its full outcome proof passes. */
    fun shouldReportSkipAdSuccess(screenChanged: Boolean, outcomeVerified: Boolean): Boolean =
        screenChanged && outcomeVerified

    fun shouldLearnSkipAd(
        label: String,
        packageBefore: String,
        packageAfter: String,
        digestBefore: String,
        digestAfter: String,
        targetGone: Boolean,
        adMarkersBefore: Boolean,
        adMarkersAfter: Boolean,
    ): Boolean {
        return isSkipAdLabel(label) &&
            packageBefore.isNotBlank() &&
            packageBefore == packageAfter &&
            digestBefore.isNotBlank() &&
            digestAfter.isNotBlank() &&
            digestBefore != digestAfter &&
            targetGone &&
            adMarkersBefore &&
            !adMarkersAfter
    }
}
