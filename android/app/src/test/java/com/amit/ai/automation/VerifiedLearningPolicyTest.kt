package com.amit.ai.automation

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VerifiedLearningPolicyTest {
    private fun eligible(
        label: String = "Skip ads",
        packageAfter: String = "com.google.android.youtube",
        digestAfter: String = "after",
        targetGone: Boolean = true,
        adMarkersBefore: Boolean = true,
        adMarkersAfter: Boolean = false,
    ) = VerifiedLearningPolicy.shouldLearnSkipAd(
        label = label,
        packageBefore = "com.google.android.youtube",
        packageAfter = packageAfter,
        digestBefore = "before",
        digestAfter = digestAfter,
        targetGone = targetGone,
        adMarkersBefore = adMarkersBefore,
        adMarkersAfter = adMarkersAfter,
    )

    @Test fun learnsOnlySkipAdWorkflow() {
        assertTrue(eligible())
        assertTrue(eligible(label = "Skip this ad"))
        assertFalse(eligible(label = "Like"))
    }

    @Test fun rejectsDifferentForegroundApp() {
        assertFalse(eligible(packageAfter = "com.android.launcher"))
    }

    @Test fun rejectsUnchangedScreen() {
        assertFalse(eligible(digestAfter = "before"))
    }

    @Test fun rejectsTargetStillVisible() {
        assertFalse(eligible(targetGone = false))
    }

    @Test fun requiresAdUiBeforeAndGoneAfter() {
        assertFalse(eligible(adMarkersBefore = false))
        assertFalse(eligible(adMarkersAfter = true))
    }

    @Test fun rejectsBlankForegroundPackage() {
        assertFalse(
            VerifiedLearningPolicy.shouldLearnSkipAd(
                label = "Skip ads",
                packageBefore = " ",
                packageAfter = " ",
                digestBefore = "before",
                digestAfter = "after",
                targetGone = true,
                adMarkersBefore = true,
                adMarkersAfter = false,
            ),
        )
    }

    @Test fun rejectsBlankScreenFingerprints() {
        assertFalse(
            VerifiedLearningPolicy.shouldLearnSkipAd(
                label = "Skip ads",
                packageBefore = "com.google.android.youtube",
                packageAfter = "com.google.android.youtube",
                digestBefore = " ",
                digestAfter = "after",
                targetGone = true,
                adMarkersBefore = true,
                adMarkersAfter = false,
            ),
        )
        assertFalse(
            VerifiedLearningPolicy.shouldLearnSkipAd(
                label = "Skip ads",
                packageBefore = "com.google.android.youtube",
                packageAfter = "com.google.android.youtube",
                digestBefore = "before",
                digestAfter = " ",
                targetGone = true,
                adMarkersBefore = true,
                adMarkersAfter = false,
            ),
        )
    }

    @Test fun bareSkipIsNotIndependentAdContext() {
        assertFalse(VerifiedLearningPolicy.isAdContextMarkerLabel("Skip"))
        assertTrue(VerifiedLearningPolicy.isAdContextMarkerLabel("Advertisement"))
        assertTrue(VerifiedLearningPolicy.isAdContextMarkerLabel("Ad 1 of 2"))
        assertTrue(VerifiedLearningPolicy.isAdContextMarkerLabel("Sponsored"))
    }

    @Test fun blocksBackWhenSkipOrAdUiIsVisible() {
        assertTrue(VerifiedLearningPolicy.shouldBlockBack(listOf("Skip")))
        assertTrue(VerifiedLearningPolicy.shouldBlockBack(listOf("Skip intro")))
        assertTrue(VerifiedLearningPolicy.shouldBlockBack(listOf("Advertisement", "Back")))
        assertTrue(VerifiedLearningPolicy.shouldBlockBack(listOf("Sponsored")))
        assertFalse(VerifiedLearningPolicy.shouldBlockBack(listOf("Home", "Settings")))
    }


    @Test fun skipAdSuccessRequiresVerifiedOutcomeNotJustScreenChange() {
        assertFalse(VerifiedLearningPolicy.shouldReportSkipAdSuccess(true, false))
        assertFalse(VerifiedLearningPolicy.shouldReportSkipAdSuccess(false, true))
        assertTrue(VerifiedLearningPolicy.shouldReportSkipAdSuccess(true, true))
    }

    @Test fun bareSkipRequiresAdContext() {
        assertTrue(VerifiedLearningPolicy.requiresAdContext("Skip"))
        assertTrue(VerifiedLearningPolicy.requiresAdContext("स्किप"))
        assertFalse(VerifiedLearningPolicy.requiresAdContext("Skip ad"))
    }

    @Test fun adUiMarkerDetectionCoversSkipVariants() {
        assertTrue(VerifiedLearningPolicy.isAdUiMarkerLabel("Skip"))
        assertTrue(VerifiedLearningPolicy.isAdUiMarkerLabel("स्किप"))
        assertTrue(VerifiedLearningPolicy.isAdUiMarkerLabel("Skip this ad"))
        assertTrue(VerifiedLearningPolicy.isAdUiMarkerLabel("Advertisement"))
        assertFalse(VerifiedLearningPolicy.isAdUiMarkerLabel("Home"))
    }

}
