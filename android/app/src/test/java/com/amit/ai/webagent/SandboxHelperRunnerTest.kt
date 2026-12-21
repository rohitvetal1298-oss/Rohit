package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SandboxHelperRunnerTest {
    private val stuck = DistilledPageState("https://a.test/", "T", "text", listOf(WebElement(1, "button", "Get link", null, "button")), emptyList(), false, false)

    private class Hands(val finding: JsFinding) : WebHands {
        val calls = ArrayList<String>()
        override suspend fun loadUrl(url: String): DistilledPageState { calls += "load $url"; return DistilledPageState(url, "T", "text", emptyList(), emptyList(), false, false) }
        override suspend fun clickElementById(id: Int): DistilledPageState { calls += "click $id"; return DistilledPageState("https://a.test/", "T", "text", listOf(WebElement(1, "button", "Get link", null, "button")), emptyList(), false, false) }
        override suspend fun waitAndDistill(seconds: Int) = distillCurrentPage()
        override suspend fun distillCurrentPage() = DistilledPageState("https://a.test/", "T", "text", listOf(WebElement(1, "button", "Get link", null, "button")), emptyList(), false, false)
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String): DownloadOutcome { calls += "dl $url"; return DownloadOutcome(url, "/f/x.pdf", true) }
        override suspend fun runSandboxedHelper(script: String): JsFinding { calls += "helper"; return finding }
        override fun destroy() {}
    }

    private class Brain(val script: String?) : WebBrain {
        var decides = 0; var proposals = 0
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
            decides++
            return if (step <= 2) AgentAction(ActionType.CLICK, targetId = 1, reason = "try") else AgentAction(ActionType.ASK_USER, reason = "stuck")
        }
        override suspend fun proposeScript(task: WebAgentTask, state: DistilledPageState, history: List<String>): String? { proposals++; return script }
    }

    private val iife = "(function(){return JSON.stringify({kind:'none',reason:'r'});})()"

    @Test fun twoUselessClicksTriggerTheHelperAndItsLinkIsDownloaded() = runBlocking {
        val hands = Hands(JsFinding.Link("https://cdn.test/notice.pdf"))
        val brain = Brain(iife)
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(WebAgentTask("https://a.test/", "get the pdf", TargetType.FILE), hands, brain, log = { logs += it })
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals("/f/x.pdf", (r as WebAgentResult.Success).dataOrPath)
        assertEquals(listOf("load https://a.test/", "click 1", "click 1", "helper", "dl https://cdn.test/notice.pdf"), hands.calls)
        assertEquals(2, brain.decides)                       // the third step came from the helper, not from Gemini
        assertEquals(1, brain.proposals)
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] Sandbox | DOM clicking/extraction failed 2x") })
    }

    @Test fun anElementFindingBecomesAClickOnTheTaggedElement() = runBlocking {
        val hands = Hands(JsFinding.Element("#real-download"))
        WebAgentRunner.run(WebAgentTask("https://a.test/", "get the pdf", TargetType.FILE, maxSteps = 4), hands, Brain(iife))
        assertTrue(hands.calls.contains("click ${JsSandbox.TAG_ID}"))
    }

    @Test fun dataFindingIsIgnoredForFileTasksButUsedForKeyTasks() = runBlocking {
        val fileRun = Hands(JsFinding.Data("KEY-1"))
        val r1 = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE, maxSteps = 4), fileRun, Brain(iife))
        assertTrue(r1 is WebAgentResult.NeedsUserInput)
        val keyRun = Hands(JsFinding.Data("KEY-1"))
        val r2 = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.KEY, maxSteps = 4), keyRun, Brain(iife))
        assertEquals("KEY-1", (r2 as WebAgentResult.Success).dataOrPath)
    }

    @Test fun invalidScriptIsNeverRun() = runBlocking {
        val hands = Hands(JsFinding.Link("https://cdn.test/a.pdf"))
        WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE, maxSteps = 4), hands, Brain("fetch('https://evil.test')"))
        assertTrue(hands.calls.none { it == "helper" })
    }

    @Test fun helperRunsAtMostTwicePerTaskAndNoHelperMeansBrainContinues() = runBlocking {
        val hands = Hands(JsFinding.None("nothing"))
        val brain = object : WebBrain {
            var proposals = 0
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) =
                AgentAction(ActionType.CLICK, targetId = 1, reason = "again")
            override suspend fun proposeScript(task: WebAgentTask, state: DistilledPageState, history: List<String>): String? { proposals++; return iife }
        }
        WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE), hands, brain)
        assertEquals(JsSandbox.MAX_RUNS_PER_TASK, brain.proposals)
    }

    @Test fun brainsWithoutHelperSupportAreUnaffected() = runBlocking {
        val hands = Hands(JsFinding.Link("https://cdn.test/a.pdf"))
        val plain = object : WebBrain {
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) =
                AgentAction(ActionType.CLICK, targetId = 1, reason = "again")
        }
        val r = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE, maxSteps = 5), hands, plain)
        assertTrue(r is WebAgentResult.Failure)
        assertTrue(hands.calls.none { it == "helper" })
    }
}
