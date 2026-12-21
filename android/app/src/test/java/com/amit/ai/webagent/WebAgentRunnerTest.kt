package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WebAgentRunnerTest {
    private fun page(url: String, vararg els: WebElement, media: List<String> = emptyList(), timer: Boolean = false) =
        DistilledPageState(url, "T", "text", els.toList(), media, timer, false)

    private class FakeHands(val pages: Map<String, DistilledPageState>, var current: String) : WebHands {
        val calls = ArrayList<String>()
        var downloadAfterClick: DownloadOutcome? = null
        private var pending: DownloadOutcome? = null
        var destroyed = false
        override suspend fun loadUrl(url: String): DistilledPageState { calls += "load $url"; current = url; return pages.getValue(url) }
        override suspend fun clickElementById(id: Int): DistilledPageState {
            calls += "click $id"; pending = downloadAfterClick
            val next = pages.getValue(current).interactiveElements.first { it.id == id }.href
            if (next != null) current = next
            return pages.getValue(current)
        }
        override suspend fun waitAndDistill(seconds: Int): DistilledPageState { calls += "wait $seconds"; return pages.getValue(current) }
        override suspend fun distillCurrentPage() = pages.getValue(current)
        override suspend fun takeDownload(): DownloadOutcome? = pending.also { pending = null }
        override suspend fun downloadUrl(url: String): DownloadOutcome { calls += "dl $url"; return DownloadOutcome(url, "/f/app.apk", true) }
        var fullText: String? = null
        override suspend fun fullVisibleText(): String? = fullText
        override fun destroy() { destroyed = true }
    }

    private class ScriptedBrain(val script: (Int, List<String>, DistilledPageState) -> AgentAction) : WebBrain {
        val seenHistory = ArrayList<List<String>>()
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
            seenHistory += history.toList(); return script(step, history, state)
        }
    }

    private val task = WebAgentTask("https://a.test/", "get the apk", TargetType.FILE)

    @Test fun waitThenClickThenDownload() = runBlocking {
        val pages = mapOf(
            "https://a.test/" to page("https://a.test/", timer = true),
            "https://a.test/2" to page("https://a.test/2", WebElement(1, "a", "Get link", "https://a.test/3", "a")),
            "https://a.test/3" to page("https://a.test/3", media = listOf("https://cdn.test/app.apk")))
        val hands = FakeHands(pages, "https://a.test/")
        val brain = ScriptedBrain { step, _, _ -> when (step) {
            1 -> AgentAction(ActionType.WAIT, waitSeconds = 3, reason = "timer")
            2 -> AgentAction(ActionType.NAVIGATE, url = "https://a.test/2", reason = "go")
            3 -> AgentAction(ActionType.CLICK, targetId = 1, reason = "get link")
            else -> AgentAction(ActionType.DOWNLOAD_URL, url = "https://cdn.test/app.apk", reason = "apk found") } }
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(task, hands, brain, log = { logs += it })
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals("/f/app.apk", (r as WebAgentResult.Success).dataOrPath)
        assertEquals(listOf("load https://a.test/", "wait 3", "load https://a.test/2", "click 1", "dl https://cdn.test/app.apk"), hands.calls)
        assertTrue(logs[0].startsWith("[JarvisWebAgent] Step 1 | Action: WAIT(3s) | URL: https://a.test/"))
        assertEquals(3, brain.seenHistory.last().size)          // history grows by one entry per step
    }

    @Test fun captchaOrLoginAsksTheUser() = runBlocking {
        val hands = FakeHands(mapOf("https://a.test/" to page("https://a.test/")), "https://a.test/")
        val r = WebAgentRunner.run(task, hands, ScriptedBrain { _, _, _ -> AgentAction(ActionType.ASK_USER, reason = "captcha") })
        assertEquals(WebAgentResult.NeedsUserInput("captcha", "https://a.test/"), r)
    }

    @Test fun stopsAtMaxStepsAndNeverExceedsTheHardLimit() = runBlocking {
        val hands = FakeHands(mapOf("https://a.test/" to page("https://a.test/")), "https://a.test/")
        val r = WebAgentRunner.run(task.copy(maxSteps = 99), hands, ScriptedBrain { _, _, _ -> AgentAction(ActionType.WAIT, waitSeconds = 1) })
        assertTrue(r is WebAgentResult.Failure)
        assertEquals(WebAgentRunner.HARD_MAX_STEPS, hands.calls.count { it.startsWith("wait") })
    }

    @Test fun clickThatTriggersADownloadFinishesWithThePath() = runBlocking {
        val pages = mapOf("https://a.test/" to page("https://a.test/", WebElement(1, "button", "Download", null, "b")))
        val hands = FakeHands(pages, "https://a.test/").also { it.downloadAfterClick = DownloadOutcome("u", "/f/x.pdf", true) }
        val r = WebAgentRunner.run(task, hands, ScriptedBrain { _, _, _ -> AgentAction(ActionType.CLICK, targetId = 1) })
        assertEquals("/f/x.pdf", (r as WebAgentResult.Success).dataOrPath)
    }

    @Test fun downloadFromTheLastClickIsNotLost() = runBlocking {
        val pages = mapOf("https://a.test/" to page("https://a.test/", WebElement(1, "button", "Download", null, "b")))
        val hands = FakeHands(pages, "https://a.test/").also { it.downloadAfterClick = DownloadOutcome("u", "/f/last.apk", true) }
        val r = WebAgentRunner.run(task.copy(maxSteps = 1), hands, ScriptedBrain { _, _, _ -> AgentAction(ActionType.CLICK, targetId = 1) })
        assertEquals("/f/last.apk", (r as WebAgentResult.Success).dataOrPath)
    }

    @Test fun extractDataReturnsTheValue() = runBlocking {
        val hands = FakeHands(mapOf("https://a.test/" to page("https://a.test/")), "https://a.test/")
        val r = WebAgentRunner.run(task, hands, ScriptedBrain { _, _, _ -> AgentAction(ActionType.EXTRACT_DATA, extractedValue = "KEY-123", reason = "found") })
        assertEquals("KEY-123", (r as WebAgentResult.Success).dataOrPath)
    }

    @Test fun brainErrorBecomesFailure() = runBlocking {
        val hands = FakeHands(mapOf("https://a.test/" to page("https://a.test/")), "https://a.test/")
        val r = WebAgentRunner.run(task, hands, ScriptedBrain { _, _, _ -> throw BrainException("All Gemini keys failed") })
        assertEquals(WebAgentResult.Failure("All Gemini keys failed"), r)
    }

    @Test fun quotaExhaustedStillReturnsPageTextForDataTask() = runBlocking {
        val hands = FakeHands(mapOf("https://a.test/" to page("https://a.test/")), "https://a.test/").also { it.fullText = "Last date 5 Jan" }
        val dataTask = WebAgentTask("https://a.test/", "read it", TargetType.DATA)
        val r = WebAgentRunner.run(dataTask, hands, ScriptedBrain { _, _, _ -> throw BrainException("All Gemini keys/models failed (every key/model is cooling down)", 429) })
        assertTrue((r as WebAgentResult.Success).dataOrPath!!.contains("Last date 5 Jan"))
    }
}
