package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class HandoffPolicyTest {
    private fun page(url: String, captcha: Boolean = false) = DistilledPageState(url, "T", "text", emptyList(), emptyList(), false, captcha)

    private class HandoffHands(val outcome: HandoffOutcome, val pages: List<DistilledPageState>) : WebHands {
        var handoffs = 0
        var next = 0
        override suspend fun loadUrl(url: String) = pages[0]
        override suspend fun clickElementById(id: Int) = pages.last()
        override suspend fun waitAndDistill(seconds: Int) = pages.last()
        override suspend fun distillCurrentPage() = pages.last()
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String) = DownloadOutcome(url, null, false)
        override suspend fun requestHandoff(reason: String, url: String): HandoffOutcome { handoffs++; return outcome }
        override fun destroy() {}
    }

    private class Brain(val script: (Int, DistilledPageState) -> AgentAction) : WebBrain {
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) = script(step, state)
    }

    private val task = WebAgentTask("https://a.test/", "get the key", TargetType.KEY, maxSteps = 3)

    @Test fun classifiesTheBlocker() {
        assertEquals("verification", HandoffPolicy.kindOf("CAPTCHA / human verification detected"))
        assertEquals("verification", HandoffPolicy.kindOf("Cloudflare check"))
        assertEquals("login", HandoffPolicy.kindOf("Login required to continue"))
        assertEquals("action", HandoffPolicy.kindOf("needs something"))
        assertEquals("Verification needed on a.test", HandoffPolicy.title("captcha", "https://a.test/x"))
    }

    @Test fun solvedCaptchaWidgetDoesNotBlockTheSameHostAgain() {
        assertTrue(HandoffPolicy.captchaStillBlocks(null, page("https://a.test/", captcha = true)))
        assertFalse(HandoffPolicy.captchaStillBlocks("a.test", page("https://a.test/next", captcha = true)))
        assertTrue(HandoffPolicy.captchaStillBlocks("a.test", page("https://other.test/", captcha = true)))
        assertFalse(HandoffPolicy.captchaStillBlocks(null, page("https://a.test/")))
    }

    @Test fun userResumesAndTheTaskFinishesInTheBackground() = runBlocking {
        val hands = HandoffHands(HandoffOutcome.RESUMED, listOf(page("https://a.test/", captcha = true), page("https://a.test/ok")))
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(task, hands, Brain { step, _ ->
            if (step == 1) AgentAction(ActionType.ASK_USER, reason = "captcha") else AgentAction(ActionType.EXTRACT_DATA, extractedValue = "KEY-1", reason = "got it")
        }, log = { logs += it })
        assertEquals("KEY-1", (r as WebAgentResult.Success).dataOrPath)
        assertEquals(1, hands.handoffs)
        assertTrue(logs.any { it.contains("Handoff | paused") })
        assertTrue(logs.any { it.contains("Handoff | user tapped Done / Resume") })
    }

    @Test fun cancelAndTimeoutEndAsNeedsUser() = runBlocking {
        for (o in listOf(HandoffOutcome.CANCELLED, HandoffOutcome.TIMED_OUT)) {
            val hands = HandoffHands(o, listOf(page("https://a.test/", captcha = true)))
            val r = WebAgentRunner.run(task, hands, Brain { _, _ -> AgentAction(ActionType.ASK_USER, reason = "captcha") })
            assertTrue("$o -> $r", r is WebAgentResult.NeedsUserInput)
        }
    }

    @Test fun pausesAtMostTwiceThenGivesUp() = runBlocking {
        val hands = HandoffHands(HandoffOutcome.RESUMED, listOf(page("https://a.test/")))
        val r = WebAgentRunner.run(task, hands, Brain { _, _ -> AgentAction(ActionType.ASK_USER, reason = "login") })
        assertTrue(r is WebAgentResult.NeedsUserInput)
        assertEquals(HandoffPolicy.MAX_HANDOFFS, hands.handoffs)
    }

    @Test fun aHandoffDoesNotUseUpAStep() = runBlocking {
        // maxSteps = 3: ask (handoff) + wait + wait + extract needs 3 real steps after the pause.
        val hands = HandoffHands(HandoffOutcome.RESUMED, listOf(page("https://a.test/")))
        var asked = false
        val r = WebAgentRunner.run(task, hands, Brain { step, _ ->
            when {
                !asked -> { asked = true; AgentAction(ActionType.ASK_USER, reason = "captcha") }
                step < 4 -> AgentAction(ActionType.WAIT, waitSeconds = 1)
                else -> AgentAction(ActionType.EXTRACT_DATA, extractedValue = "K", reason = "ok")
            }
        })
        assertTrue(r.toString(), r is WebAgentResult.Success)
    }
}
