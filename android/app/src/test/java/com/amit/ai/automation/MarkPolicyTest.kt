package com.amit.ai.automation

import com.amit.ai.automation.MarkPolicy.Box
import com.amit.ai.automation.MarkPolicy.Item
import org.junit.Assert.*
import org.junit.Test

class MarkPolicyTest {
    private fun item(label: String, l: Int, t: Int, cls: String = "Button", id: String = "") =
        Item(label, cls, id, Box(l, t, l + 200, t + 100))

    @Test fun sameControlIsFoundAgainEvenIfItMovedALittle() {
        val old = item("Search", 100, 100)
        val live = listOf(item("Home", 100, 900), item("Search", 100, 140))
        val m = MarkPolicy.matchLive(old, live, tightPx = 60, loosePx = 800)
        assertNotNull(m)
        assertEquals(1, m!!.liveIndex)
    }

    @Test fun aGoneElementIsNeverReplacedByAnotherLabel() {
        val old = item("Search", 100, 100)
        val live = listOf(item("Voice search", 100, 100), item("Home", 100, 900))
        assertNull(MarkPolicy.matchLive(old, live, 60, 800))
    }

    @Test fun lookAlikesMustStayWithinTheTightDistance() {
        val old = item("Play", 100, 1000)
        // the list scrolled by one row: the "Play" that is now nearest belongs to another row
        val live = listOf(item("Play", 100, 1300), item("Play", 100, 1600))
        assertNull(MarkPolicy.matchLive(old, live, tightPx = 60, loosePx = 800))
        val close = listOf(item("Play", 100, 1020), item("Play", 100, 1600))
        assertEquals(0, MarkPolicy.matchLive(old, close, 60, 800)!!.liveIndex)
    }

    @Test fun aSingleCandidateMayMoveFurtherButNotAcrossTheScreen() {
        val old = item("Subscribe", 100, 500)
        assertNotNull(MarkPolicy.matchLive(old, listOf(item("Subscribe", 100, 900)), 60, 800))
        assertNull(MarkPolicy.matchLive(old, listOf(item("Subscribe", 100, 2000)), 60, 800))
    }

    @Test fun labelMatchIgnoresCaseAndSpacing() {
        val old = item("Skip  Ads", 0, 0)
        assertNotNull(MarkPolicy.matchLive(old, listOf(item("skip ads", 0, 10)), 60, 800))
    }

    @Test fun resourceIdKeepsAnIconButtonIdentity() {
        val old = Item("btn_search", "ImageButton", "app:id/btn_search", Box(0, 0, 100, 100))
        val live = listOf(Item("btn_search", "ImageButton", "app:id/btn_search", Box(0, 30, 100, 130)))
        assertNotNull(MarkPolicy.matchLive(old, live, 60, 800))
    }

    @Test fun anUnlabelledControlOnlyMatchesInTheSamePlace() {
        val old = Item("", "View", "", Box(0, 0, 100, 100))
        assertNotNull(MarkPolicy.matchLive(old, listOf(Item("", "View", "", Box(5, 5, 105, 105))), 60, 800))
        assertNull(MarkPolicy.matchLive(old, listOf(Item("", "View", "", Box(0, 400, 100, 500))), 60, 800))
    }

    @Test fun settleWaitsForTheFirstChangeThenForQuiet() {
        // nothing changed yet
        assertNull(MarkPolicy.settleDecision(0, 300, null, 600, 150, 1500))
        assertEquals(MarkPolicy.Settled.NO_CHANGE, MarkPolicy.settleDecision(0, 600, null, 600, 150, 1500))
        // a change at 200 ms: still moving at 300, quiet at 350
        assertNull(MarkPolicy.settleDecision(0, 300, 200L, 600, 150, 1500))
        assertEquals(MarkPolicy.Settled.QUIET, MarkPolicy.settleDecision(0, 350, 200L, 600, 150, 1500))
        // an animation that never stops is cut off by the cap
        assertEquals(MarkPolicy.Settled.CAP, MarkPolicy.settleDecision(0, 1500, 1490L, 600, 150, 1500))
    }

    @Test fun tagGoesToTheFirstFreeCorner() {
        val box = Box(100, 100, 400, 200)
        val first = MarkPolicy.placeTag(box, 30, 20, emptyList(), 1000, 1000)
        assertEquals(Box(100, 100, 130, 120), first)
        val second = MarkPolicy.placeTag(box, 30, 20, listOf(first), 1000, 1000)
        assertEquals(Box(370, 100, 400, 120), second)
        // tags never leave the picture
        val edge = MarkPolicy.placeTag(Box(0, 0, 50, 50), 30, 20, emptyList(), 1000, 1000)
        assertTrue(edge.l >= 0 && edge.t >= 0)
    }
}
