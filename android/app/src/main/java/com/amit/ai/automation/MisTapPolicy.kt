package com.amit.ai.automation

import java.util.Locale

/**
 * Mis-tap watchdog rules for AutoTapWatcher (pure, JVM-tested in MisTapPolicyTest).
 *
 * After an auto-tap the screen is classified. If the tap hit the ad itself (the app was left, or an
 * ad landing page opened in the same app) the watcher presses BACK and lets the next scan retry,
 * at most [MAX_RETRIES] times. After that it stops and hands the problem to the user.
 */
object MisTapPolicy {

    const val MAX_RETRIES = 2

    enum class Verdict { OK, LEFT_APP, AD_LANDING, NO_EFFECT }
    enum class Plan { NONE, BACK_AND_RETRY, ESCALATE }

    /** Words that show an ad destination (store page, advertiser site) instead of the video. */
    private val landingMarkers = listOf(
        "open in play store", "google play", "install", "visit advertiser", "visit site", "go to site",
        "download now", "open in browser", "open with", "continue to",
    )

    /** The assistant overlay and the notification shade are not "an ad took us somewhere": never press BACK for them. */
    val IGNORED_PACKAGES = setOf("com.amit.ai", "com.android.systemui")

    private fun norm(s: String) = s.lowercase(Locale.ROOT).replace(Regex("\\s+"), " ").trim()

    /**
     * @param targetStillVisible the exact control we tapped is still on screen
     * @param adUiAfter          ad UI markers are still visible
     * @param digestChanged      the screen fingerprint changed at all
     */
    fun classify(
        packageBefore: String,
        packageAfter: String,
        labelsAfter: List<String>,
        targetStillVisible: Boolean,
        adUiAfter: Boolean,
        digestChanged: Boolean,
    ): Verdict {
        if (packageAfter != packageBefore) return if (packageAfter in IGNORED_PACKAGES) Verdict.NO_EFFECT else Verdict.LEFT_APP
        if (!digestChanged || targetStillVisible) return Verdict.NO_EFFECT
        if (adUiAfter) return Verdict.OK // same ad, new state: not our business
        val hit = labelsAfter.any { l -> val n = norm(l); n.length <= 40 && landingMarkers.any { n == it || n.startsWith("$it ") } }
        return if (hit) Verdict.AD_LANDING else Verdict.OK
    }

    /** What to do after [verdict]; [retriesUsed] counts the BACK-and-retry rounds already spent on this rule. */
    fun plan(verdict: Verdict, retriesUsed: Int, visibleLabelsAfter: List<String>): Plan = when (verdict) {
        Verdict.OK, Verdict.NO_EFFECT -> Plan.NONE
        Verdict.LEFT_APP, Verdict.AD_LANDING -> when {
            retriesUsed >= MAX_RETRIES -> Plan.ESCALATE
            // The existing rule: never press BACK while an ad / Skip control is on screen.
            VerifiedLearningPolicy.shouldBlockBack(visibleLabelsAfter) -> Plan.ESCALATE
            else -> Plan.BACK_AND_RETRY
        }
    }
}
