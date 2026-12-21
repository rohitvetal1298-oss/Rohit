package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DomainPlaybookTest {
    private val store = MemStore()
    private val book = DomainPlaybook(store)
    private val click = PlaybookStep(PlaybookStep.CLICK, "Get link", "a", "a.btn", 0)
    private val wait = PlaybookStep(PlaybookStep.WAIT, "", "", "", 8)

    @Test fun hostIsNormalised() {
        assertEquals("short.test", DomainPlaybook.hostOf("https://www.Short.test/abc?x=1"))
        assertEquals("", DomainPlaybook.hostOf("not a url"))
    }

    @Test fun savesOnlyStepsAndNeverHtml() {
        book.save("short.test", TargetType.FILE, listOf(wait, click))
        val raw = store.json!!
        assertTrue(raw.contains("Get link"))
        assertFalse(raw.contains("<"))                                     // no markup is ever stored
        assertEquals(listOf(wait, click), book.get("short.test", TargetType.FILE)!!.steps)
        assertNull(book.get("short.test", TargetType.KEY))                  // keyed by target type too
        assertNull(book.get("other.test", TargetType.FILE))
    }

    @Test fun aSequenceWithoutAnyClickIsNotWorthSaving() {
        book.save("short.test", TargetType.FILE, listOf(wait))
        assertNull(book.get("short.test", TargetType.FILE))
    }

    @Test fun twoFailuresInARowDropThePlaybookASuccessClearsTheStreak() {
        book.save("short.test", TargetType.FILE, listOf(click))
        book.markUsed("short.test", TargetType.FILE, false)
        assertNotNull(book.get("short.test", TargetType.FILE))
        book.markUsed("short.test", TargetType.FILE, true)
        book.markUsed("short.test", TargetType.FILE, false)
        assertNotNull(book.get("short.test", TargetType.FILE))
        book.markUsed("short.test", TargetType.FILE, false)
        assertNull(book.get("short.test", TargetType.FILE))
    }

    @Test fun matchFindsTheSameButtonByTagAndText() {
        val els = listOf(WebElement(1, "a", "Home", null, "a.nav"), WebElement(7, "a", " get LINK ", null, "a.btn2"), WebElement(8, "button", "Get link", null, "b"))
        assertEquals(7, DomainPlaybook.match(click, els)!!.id)
        assertNull(DomainPlaybook.match(click, listOf(WebElement(1, "a", "Continue", null, "a"))))
    }

    // ---- runner integration: a repeat visit replays the clicks and never calls the Brain for them

    private val pageUrl = "https://short.test/s/abc"
    private fun page(vararg els: WebElement) = DistilledPageState(pageUrl, "T", "text", els.toList(), emptyList(), false, false)

    private class Hands(val state: DistilledPageState) : WebHands {
        val clicks = ArrayList<Int>()
        override suspend fun loadUrl(url: String) = state
        override suspend fun clickElementById(id: Int): DistilledPageState { clicks += id; return state }
        override suspend fun waitAndDistill(seconds: Int) = state
        override suspend fun distillCurrentPage() = state
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String) = DownloadOutcome(url, null, false, "n/a")
        override fun destroy() {}
    }

    private class Brain(val script: List<AgentAction>) : WebBrain {
        var calls = 0
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) = script[minOf(calls++, script.size - 1)]
    }

    private val task = WebAgentTask(pageUrl, "get the key", TargetType.KEY)

    @Test fun firstVisitLearnsAndSecondVisitReplaysWithoutAskingTheBrainForTheClick() = runBlocking {
        val els = arrayOf(WebElement(4, "a", "Get link", null, "a.btn"))
        val h1 = Hands(page(*els))
        val b1 = Brain(listOf(AgentAction(ActionType.CLICK, targetId = 4, reason = "get link"),
            AgentAction(ActionType.EXTRACT_DATA, extractedValue = "KEY-123", reason = "key")))
        val r1 = WebAgentRunner.run(task, h1, b1, playbook = book, verifier = WebMissionVerifier(FakeProbe()))
        assertEquals("KEY-123", (r1 as WebAgentResult.Success).dataOrPath)
        assertEquals(2, b1.calls)
        assertNotNull(book.get("short.test", TargetType.KEY))

        // The element id changes between visits; the playbook finds it again by its text.
        val h2 = Hands(page(WebElement(11, "a", "Get link", null, "a.btn")))
        val b2 = Brain(listOf(AgentAction(ActionType.EXTRACT_DATA, extractedValue = "KEY-456", reason = "key")))
        val logs = ArrayList<String>()
        val r2 = WebAgentRunner.run(task, h2, b2, playbook = book, log = { logs += it }, verifier = WebMissionVerifier(FakeProbe()))
        assertEquals("KEY-456", (r2 as WebAgentResult.Success).dataOrPath)
        assertEquals(listOf(11), h2.clicks)
        assertEquals(1, b2.calls)                                           // only the final extraction needed Gemini
        assertTrue(logs.any { it.contains("Playbook hit") })
    }

    @Test fun aStalePlaybookFallsBackToTheBrainAndIsDroppedAfterTwoFailedRuns() = runBlocking {
        book.save("short.test", TargetType.KEY, listOf(click))
        repeat(2) {
            val h = Hands(page(WebElement(1, "a", "Something else", null, "a")))
            val b = Brain(listOf(AgentAction(ActionType.ASK_USER, reason = "stuck")))
            val logs = ArrayList<String>()
            WebAgentRunner.run(task.copy(maxSteps = 1), h, b, playbook = book, log = { logs += it })
            assertTrue(logs.any { it.contains("Playbook miss") })
            assertEquals(1, b.calls)
        }
        // ASK_USER is not a verdict on the playbook; it survives. Now two real failed runs drop it.
        book.markUsed("short.test", TargetType.KEY, false); book.markUsed("short.test", TargetType.KEY, false)
        assertNull(book.get("short.test", TargetType.KEY))
    }
}
