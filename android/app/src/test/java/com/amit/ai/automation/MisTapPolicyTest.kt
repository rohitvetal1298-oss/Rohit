package com.amit.ai.automation

import com.amit.ai.automation.MisTapPolicy.Plan
import com.amit.ai.automation.MisTapPolicy.Verdict
import org.junit.Assert.*
import org.junit.Test

class MisTapPolicyTest {
    private fun c(after: String = "app", labels: List<String> = emptyList(), still: Boolean = false, adUi: Boolean = false, changed: Boolean = true) =
        MisTapPolicy.classify("app", after, labels, still, adUi, changed)

    @Test fun leavingTheAppIsAMisTap() = assertEquals(Verdict.LEFT_APP, c(after = "com.android.chrome"))
    @Test fun ourOwnOverlayAndTheShadeAreIgnored() {
        assertEquals(Verdict.NO_EFFECT, c(after = "com.amit.ai"))
        assertEquals(Verdict.NO_EFFECT, c(after = "com.android.systemui"))
    }
    @Test fun adLandingPageInTheSameAppIsAMisTap() = assertEquals(Verdict.AD_LANDING, c(labels = listOf("Open in Play Store", "Home")))
    @Test fun skippedAdIsOk() = assertEquals(Verdict.OK, c(labels = listOf("Home", "Subscribe")))
    @Test fun sameAdStillPlayingIsNotAMisTap() = assertEquals(Verdict.OK, c(labels = listOf("Install"), adUi = true))
    @Test fun nothingChangedIsNoEffectNotMisTap() {
        assertEquals(Verdict.NO_EFFECT, c(changed = false))
        assertEquals(Verdict.NO_EFFECT, c(still = true))
    }
    @Test fun longSentencesContainingInstallAreNotLandingMarkers() =
        assertEquals(Verdict.OK, c(labels = listOf("You can install this later from your library settings page")))

    @Test fun backAndRetryTwiceThenEscalate() {
        assertEquals(Plan.BACK_AND_RETRY, MisTapPolicy.plan(Verdict.LEFT_APP, 0, listOf("Chrome")))
        assertEquals(Plan.BACK_AND_RETRY, MisTapPolicy.plan(Verdict.AD_LANDING, 1, emptyList()))
        assertEquals(Plan.ESCALATE, MisTapPolicy.plan(Verdict.LEFT_APP, 2, emptyList()))
    }
    @Test fun neverPressBackOverAnAdOrSkipControl() =
        assertEquals(Plan.ESCALATE, MisTapPolicy.plan(Verdict.AD_LANDING, 0, listOf("Skip ads")))
    @Test fun okAndNoEffectDoNothing() {
        assertEquals(Plan.NONE, MisTapPolicy.plan(Verdict.OK, 0, emptyList()))
        assertEquals(Plan.NONE, MisTapPolicy.plan(Verdict.NO_EFFECT, 5, emptyList()))
    }
}
