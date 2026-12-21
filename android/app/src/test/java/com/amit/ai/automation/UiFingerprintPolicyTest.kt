package com.amit.ai.automation

import com.amit.ai.automation.UiFingerprintPolicy.Fingerprint
import com.amit.ai.automation.UiFingerprintPolicy.How
import org.junit.Assert.*
import org.junit.Test

class UiFingerprintPolicyTest {
    private fun fp(id: String, text: String, x: Double, y: Double, cls: String = "Button") =
        Fingerprint(id, text, cls, "h", x, y, 0.2, 0.05)

    @Test fun idAndTextMatchWinsOverTextOnly() {
        val old = fp("app:id/dl", "Download", 0.5, 0.8)
        val live = listOf(fp("", "Download", 0.5, 0.82), fp("app:id/dl", "Download", 0.5, 0.8))
        val m = UiFingerprintPolicy.matchLive(old, live)!!
        assertEquals(1, m.liveIndex)
        assertEquals(How.ID_AND_TEXT, m.how)
    }

    @Test fun dynamicTextStillMatchesByIdAndPlace() {
        val old = fp("app:id/timer", "Resend in 30s", 0.5, 0.5)
        val m = UiFingerprintPolicy.matchLive(old, listOf(fp("app:id/timer", "Resend in 12s", 0.5, 0.5)))!!
        assertEquals(How.ID_ONLY, m.how)
    }

    @Test fun renamedIdMatchesByTextNearTheSamePlace() {
        val old = fp("app:id/old", "Submit", 0.5, 0.9)
        val m = UiFingerprintPolicy.matchLive(old, listOf(fp("app:id/new", "Submit", 0.5, 0.91)))!!
        assertEquals(How.TEXT_ONLY, m.how)
    }

    @Test fun farAwayLookAlikeIsDrift() {
        val old = fp("", "Play", 0.5, 0.2)
        assertNull(UiFingerprintPolicy.matchLive(old, listOf(fp("", "Play", 0.5, 0.7))))
    }

    @Test fun indistinguishableLookAlikesTapNothing() {
        val old = fp("", "Play", 0.5, 0.5)
        val live = listOf(fp("", "Play", 0.5, 0.505), fp("", "Play", 0.5, 0.51))
        assertNull(UiFingerprintPolicy.matchLive(old, live))
    }

    @Test fun differentLabelIsNeverSubstituted() {
        assertNull(UiFingerprintPolicy.matchLive(fp("", "Search", 0.5, 0.1), listOf(fp("", "Voice search", 0.5, 0.1))))
    }

    @Test fun relocateHealsARenamedButSimilarControl() {
        val old = fp("app:id/a", "Download PDF", 0.5, 0.8)
        val live = listOf(fp("app:id/b", "Download PDF file", 0.55, 0.82), fp("", "Share", 0.5, 0.9))
        val m = UiFingerprintPolicy.relocate(old, live)!!
        assertEquals(0, m.liveIndex)
        assertEquals(How.HEALED_TEXT, m.how)
    }

    @Test fun relocateRefusesUnrelatedOrFarControls() {
        val old = fp("", "Download PDF", 0.5, 0.8)
        assertNull(UiFingerprintPolicy.relocate(old, listOf(fp("", "Settings", 0.5, 0.8))))
        assertNull(UiFingerprintPolicy.relocate(old, listOf(fp("", "Download PDF", 0.5, 0.2))))
        assertNull(UiFingerprintPolicy.relocate(fp("app:id/x", "", 0.5, 0.5), listOf(fp("app:id/x", "", 0.5, 0.5))))
    }

    @Test fun structureHashIgnoresOrderAndText() {
        assertEquals(UiFingerprintPolicy.structureHash(listOf("a", "b", "")), UiFingerprintPolicy.structureHash(listOf("b", "a")))
        assertNotEquals(UiFingerprintPolicy.structureHash(listOf("a")), UiFingerprintPolicy.structureHash(listOf("a", "c")))
    }

    @Test fun makeBuildsRelativeCoordinatesAndRejectsBadBounds() {
        val f = UiFingerprintPolicy.make("id", "OK", "android.widget.Button", "h", 100, 200, 300, 260, 1000, 2000)!!
        assertEquals(0.2, f.relX, 1e-9); assertEquals(0.115, f.relY, 1e-9); assertEquals("Button", f.className)
        assertNull(UiFingerprintPolicy.make("id", "OK", "B", "h", 300, 200, 100, 260, 1000, 2000))
        assertNull(UiFingerprintPolicy.make("id", "OK", "B", "h", 0, 0, 10, 10, 0, 2000))
    }

    @Test fun onlyIdentifiableSafeStepsAreRecordable() {
        assertTrue(UiFingerprintPolicy.isRecordable(fp("", "Next", 0.5, 0.5), password = false, risky = false))
        assertFalse(UiFingerprintPolicy.isRecordable(fp("", "Next", 0.5, 0.5), password = true, risky = false))
        assertFalse(UiFingerprintPolicy.isRecordable(fp("", "Pay now", 0.5, 0.5), password = false, risky = true))
        assertFalse(UiFingerprintPolicy.isRecordable(fp("", "", 0.5, 0.5), password = false, risky = false))
    }

    @Test fun flowNamesAreCleaned() {
        assertEquals("exam_form_download", UiFingerprintPolicy.cleanFlowName("  Exam Form: Download! "))
        assertEquals("", UiFingerprintPolicy.cleanFlowName("!!!"))
    }

    @Test fun threeFailsInARowQuarantine() {
        assertEquals("verified", UiFingerprintPolicy.statusAfter(2))
        assertEquals("quarantined", UiFingerprintPolicy.statusAfter(3))
    }
}
