package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualEyeRunnerTest {
    private val canvasPage = DistilledPageState("https://a.test/", "T", "", emptyList(), emptyList(), false, false, visualHint = true)
    private val donePage = DistilledPageState("https://a.test/done", "T", "ok", emptyList(), listOf("https://cdn.test/f.pdf"), false, false)

    private class Hands(val first: DistilledPageState, val after: DistilledPageState, val frame: VisualFrame?) : WebHands {
        val calls = ArrayList<String>(); var cur = first
        override suspend fun loadUrl(url: String): DistilledPageState { calls += "load"; return cur }
        override suspend fun clickElementById(id: Int) = cur
        override suspend fun waitAndDistill(seconds: Int) = cur
        override suspend fun distillCurrentPage() = cur
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String): DownloadOutcome { calls += "dl $url"; return DownloadOutcome(url, "/f/f.pdf", true) }
        override suspend fun captureVisualFrame(): VisualFrame? { calls += "capture"; return frame }
        override suspend fun tapAtFraction(fx: Double, fy: Double): DistilledPageState { calls += "tap ${(fx * 100).toInt()},${(fy * 100).toInt()}"; cur = after; return after }
        override fun destroy() {}
    }

    private class Brain(val vision: VisualFinding?) : WebBrain {
        var visions = 0; var decides = 0
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
            decides++
            return if (state.mediaLinks.isNotEmpty()) AgentAction(ActionType.DOWNLOAD_URL, url = state.mediaLinks[0], reason = "file")
            else AgentAction(ActionType.ASK_USER, reason = "empty page")
        }
        override suspend fun askVision(task: WebAgentTask, state: DistilledPageState, frame: VisualFrame): VisualFinding? { visions++; return vision }
    }

    private val frame = VisualFrame("AAAA", 720, 1466)

    @Test fun canvasButtonIsTappedThenTheNormalLoopContinues() = runBlocking {
        val hands = Hands(canvasPage, donePage, frame); val brain = Brain(VisualFinding.Tap(0.5, 0.8, "Download"))
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(WebAgentTask("https://a.test/", "get pdf", TargetType.FILE), hands, brain, log = { logs += it })
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals(listOf("load", "capture", "tap 50,80", "dl https://cdn.test/f.pdf"), hands.calls)
        assertEquals(1, brain.visions)
        assertEquals(1, brain.decides)                      // Gemini was asked for an action only after the tap worked
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] VisualEye | no actionable element") })
    }

    @Test fun pagesWithoutAVisualHintNeverTakeAScreenshot() = runBlocking {
        val hands = Hands(canvasPage.copy(visualHint = false), donePage, frame)
        WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE), hands, Brain(null))
        assertTrue(hands.calls.none { it == "capture" })
    }

    @Test fun visionTextIsUsedForKeyTasksAndIgnoredForFileTasks() = runBlocking {
        val key = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.KEY), Hands(canvasPage, donePage, frame), Brain(VisualFinding.Text("ABCD-1234")))
        assertEquals("ABCD-1234", (key as WebAgentResult.Success).dataOrPath)
        val file = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE), Hands(canvasPage, donePage, frame), Brain(VisualFinding.Text("ABCD-1234")))
        assertTrue(file is WebAgentResult.NeedsUserInput)
    }

    @Test fun noFrameOrNoAnswerFallsBackToTheBrainAndRunsAtMostTwice() = runBlocking {
        val h1 = Hands(canvasPage, donePage, null); val b1 = Brain(null)
        val r = WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE), h1, b1)
        assertTrue(r is WebAgentResult.NeedsUserInput)
        assertEquals(0, b1.visions)
        val looping = object : WebBrain {
            var visions = 0
            override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState) = AgentAction(ActionType.WAIT, waitSeconds = 1)
            override suspend fun askVision(task: WebAgentTask, state: DistilledPageState, frame: VisualFrame): VisualFinding? { visions++; return VisualFinding.None("x") }
        }
        WebAgentRunner.run(WebAgentTask("https://a.test/", "g", TargetType.FILE), Hands(canvasPage, donePage, frame), looping)
        assertEquals(VisualEye.MAX_RUNS_PER_TASK, looping.visions)
    }
}
