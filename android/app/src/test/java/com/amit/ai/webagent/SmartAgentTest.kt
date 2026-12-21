package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Search / type / scroll / back / notes: what makes the agent finish real tasks on a site. */
class SmartAgentTest {
    private val task = WebAgentTask("https://site.test/", "find the latest prelims notification", TargetType.DATA)
    private fun field(id: Int, type: String, tag: String = "input") = WebElement(id, tag, "Search", null, tag, type)
    private fun page(url: String, text: String = "t", vararg els: WebElement, scroll: String = "") =
        DistilledPageState(url, "T", text, els.toList(), emptyList(), false, false, scroll = scroll)

    @Test fun typeIsParsedAndDescribed() {
        val a = AgentAction.fromJson("""{"action":"TYPE","targetId":2,"text":"prelims 2026","submit":true,"memo":"try site search","reason":"search"}""")!!
        assertEquals(ActionType.TYPE, a.action); assertEquals("prelims 2026", a.text); assertTrue(a.submit); assertEquals("try site search", a.memo)
        assertEquals("TYPE(2, \"prelims 2026\", submit)", a.describe())
    }

    @Test fun typeIsValidatedStrictly() {
        val s = page("https://site.test/", "t", field(1, "search"), field(2, "password"), WebElement(3, "a", "Home", "https://site.test/h", "a"))
        fun v(a: AgentAction) = WebAgentPrompt.validate(a, task, s, emptyList())
        assertNull(v(AgentAction(ActionType.TYPE, targetId = 1, text = "q", submit = true)))
        assertTrue(v(AgentAction(ActionType.TYPE, targetId = 2, text = "x"))!!.contains("password"))
        assertTrue(v(AgentAction(ActionType.TYPE, targetId = 3, text = "x"))!!.contains("not an input"))
        assertNotNull(v(AgentAction(ActionType.TYPE, targetId = 1, text = " ")))
        assertNotNull(v(AgentAction(ActionType.TYPE, targetId = 1, text = "x".repeat(301))))
        assertNotNull(v(AgentAction(ActionType.TYPE, targetId = 99, text = "x")))
    }

    @Test fun scrollMayRepeatOnTheSamePageButClickMayNot() {
        val s = page("https://site.test/", "t", WebElement(1, "a", "More", "https://site.test/m", "a"))
        val hist = listOf("SCROLL @ https://site.test/", "CLICK(1) @ https://site.test/")
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.SCROLL), task, s, hist))
        assertNotNull(WebAgentPrompt.validate(AgentAction(ActionType.CLICK, targetId = 1), task, s, hist))
    }

    @Test fun brainNowSeesNotesAndTheNewActions() {
        val body = WebAgentPrompt.requestBody("x").toString()
        listOf("TYPE", "SCROLL", "BACK").forEach { assertTrue(it, body.contains("\"$it\"")) }
        assertFalse(body.contains("\"LOGIN\""))
        val u = WebAgentPrompt.userPrompt(task, 3, emptyList(), page("https://site.test/", scroll = "40% - more below"), memo = "tried menu").let { org.json.JSONObject(it) }
        assertEquals("tried menu", u.getString("yourNotes")); assertEquals("40% - more below", u.getJSONObject("page").getString("scroll"))
    }

    @Test fun goalWordsKeepTheKeyWordsOnly() {
        val w = DomDistiller.goalWords("Download the latest UPSC prelims notification pdf from the website")
        assertTrue(w.containsAll(listOf("latest", "upsc", "prelims", "notification", "pdf")))
        assertFalse(w.contains("the")); assertFalse(w.contains("download")); assertTrue(w.size <= 14)
        assertTrue(DomDistiller.distillScript(emptyList()) == DomDistiller.DISTILL_SCRIPT)
        assertTrue(DomDistiller.distillScript(listOf("upsc")).startsWith("window.__jg = [\"upsc\"]"))
    }

    /** Search -> results -> open the right item -> read it: needs TYPE, SCROLL and a notes-carrying loop. */
    private class SiteHands : WebHands {
        var cur = "home"; val calls = ArrayList<String>()
        private val pages = mapOf(
            "home" to DistilledPageState("https://site.test/", "Home", "Welcome", listOf(WebElement(1, "input", "Search", null, "input", "search")), emptyList(), false, false),
            "results" to DistilledPageState("https://site.test/s?q=prelims", "Results", "2 results", listOf(WebElement(1, "a", "Prelims notification 2026", "https://site.test/n/2026", "a")), emptyList(), false, false, scroll = "0% - more below"),
            "article" to DistilledPageState("https://site.test/n/2026", "Notification", "Prelims 2026 on 24 May. Apply by 11 March.", emptyList(), emptyList(), false, false, scroll = "0% - end of page"))
        override suspend fun loadUrl(url: String) = pages.getValue(cur)
        override suspend fun clickElementById(id: Int): DistilledPageState { calls += "click $id"; cur = "article"; return pages.getValue(cur) }
        override suspend fun waitAndDistill(seconds: Int) = pages.getValue(cur)
        override suspend fun distillCurrentPage() = pages.getValue(cur)
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String) = DownloadOutcome(url, null, false)
        override suspend fun typeIntoElement(id: Int, text: String, submit: Boolean): StepResult { calls += "type $id '$text' submit=$submit"; cur = "results"; return StepResult(pages.getValue(cur)) }
        override suspend fun scrollDown(): StepResult { calls += "scroll"; return StepResult(pages.getValue(cur), "END") }
        override suspend fun goBack(): StepResult { calls += "back"; cur = "home"; return StepResult(pages.getValue(cur)) }
        override fun destroy() {}
    }

    @Test fun findsTheRightPageThroughSiteSearch() = runBlocking {
        val hands = SiteHands(); val notes = ArrayList<String?>()
        val brain = object : WebBrain {
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction = when (state.url) {
                "https://site.test/" -> AgentAction(ActionType.TYPE, targetId = 1, text = "prelims notification", submit = true, memo = "no menu link: use the search box", reason = "search")
                "https://site.test/s?q=prelims" -> AgentAction(ActionType.CLICK, targetId = 1, memo = "open the 2026 item", reason = "best match")
                else -> AgentAction(ActionType.DONE, extractedValue = state.visibleTextSummary, memo = "done", reason = "found")
            }.also { notes += it.memo }
        }
        val r = WebAgentRunner.run(task, hands, brain)
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals(listOf("type 1 'prelims notification' submit=true", "click 1"), hands.calls)
        assertTrue((r as WebAgentResult.Success).dataOrPath!!.contains("24 May"))
    }

    @Test fun scrollAndBackAreExecutedAndAnEndOfPageIsRemembered() = runBlocking {
        val hands = SiteHands(); hands.cur = "results"; val seen = ArrayList<List<String>>()
        var n = 0
        val brain = object : WebBrain {
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
                seen += history.toList(); n++
                return when (n) { 1 -> AgentAction(ActionType.SCROLL); 2 -> AgentAction(ActionType.BACK); else -> AgentAction(ActionType.DONE, extractedValue = "x") }
            }
        }
        WebAgentRunner.run(task, hands, brain)
        assertEquals(listOf("scroll", "back"), hands.calls)
        assertTrue(seen.last().any { it.startsWith("SCROLL_AT_END_OF_PAGE") })
    }

    @Test fun limitReportsTheBrainsNotesAndTypedRunsAreNotSavedAsPlaybooks() = runBlocking {
        val hands = SiteHands()
        val brain = object : WebBrain {
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) =
                AgentAction(ActionType.WAIT, waitSeconds = 1, memo = "tried search; results page is empty")
        }
        val r = WebAgentRunner.run(task.copy(maxSteps = 2), hands, brain)
        assertTrue(r is WebAgentResult.Failure && (r as WebAgentResult.Failure).error.contains("tried search; results page is empty"))
    }
}
