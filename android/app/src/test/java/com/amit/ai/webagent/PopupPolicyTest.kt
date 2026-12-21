package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PopupPolicyTest {
    private var t = 0L
    private val p = PopupPolicy({ t })

    @Test fun aRealTargetBlankLinkIsSwappedIntoTheActiveWebView() {
        assertEquals(PopupPolicy.Decision.Swap("https://dl.test/get?id=7"), p.decide("https://dl.test/get?id=7"))
    }

    @Test fun emptyAndNonWebPopupsAreDropped() {
        for (u in listOf(null, "", "about:blank", "intent://x#Intent;end", "market://details?id=a", "javascript:void(0)"))
            assertTrue("$u", p.decide(u) is PopupPolicy.Decision.Drop)
    }

    @Test fun theSamePopupOverAndOverIsALoopAndIsDropped() {
        assertTrue(p.decide("https://ads.test/x") is PopupPolicy.Decision.Swap)
        t += 500
        assertTrue(p.decide("https://ads.test/x/") is PopupPolicy.Decision.Swap)   // trailing slash = same URL
        t += 500
        val d = p.decide("https://ads.test/x")
        assertTrue(d.toString(), d is PopupPolicy.Decision.Drop && d.why.contains("loop"))
    }

    @Test fun aBurstOfPopupsIsFloodDroppedButLaterOnesPassAgain() {
        for (i in 1..3) { assertTrue(p.decide("https://a.test/$i") is PopupPolicy.Decision.Swap); t += 100 }
        val d = p.decide("https://a.test/4")
        assertTrue(d.toString(), d is PopupPolicy.Decision.Drop && d.why.contains("flood"))
        t += 9_000
        assertTrue(p.decide("https://a.test/5") is PopupPolicy.Decision.Swap)
    }

    @Test fun redirectPingPongIsDetectedButAnOrdinaryChainIsNot() {
        val chain = listOf("https://a.test/", "https://b.test/", "https://a.test/", "https://b.test/", "https://a.test/")
        assertTrue(PopupPolicy.isRedirectLoop("https://a.test", chain))
        assertFalse(PopupPolicy.isRedirectLoop("https://b.test/", chain))
        assertFalse(PopupPolicy.isRedirectLoop("https://c.test/", chain))
    }
}
