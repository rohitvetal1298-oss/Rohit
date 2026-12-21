package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebAgentPromptTest {
    private val task = WebAgentTask("https://start.test/", "get the apk", TargetType.FILE)
    private val state = DistilledPageState("https://start.test/p", "T", "Your code is 1234 see https://start.test/txt",
        listOf(WebElement(1, "a", "Get link", "https://start.test/go", "a.btn"), WebElement(2, "button", "Continue", null, "button#c")),
        listOf("https://cdn.test/app.apk"), activeTimersDetected = false, possibleCaptcha = false)

    @Test fun clickMustUseAnIdFromThePage() {
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.CLICK, targetId = 2), task, state, emptyList()))
        assertNotNull(WebAgentPrompt.validate(AgentAction(ActionType.CLICK, targetId = 9), task, state, emptyList()))
        assertNotNull(WebAgentPrompt.validate(AgentAction(ActionType.CLICK), task, state, emptyList()))
    }

    @Test fun urlsMustComeFromThePage() {
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.DOWNLOAD_URL, url = "https://cdn.test/app.apk"), task, state, emptyList()))
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.NAVIGATE, url = "https://start.test/go"), task, state, emptyList()))
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.NAVIGATE, url = "https://start.test/txt"), task, state, emptyList()))
        assertNotNull(WebAgentPrompt.validate(AgentAction(ActionType.DOWNLOAD_URL, url = "https://evil.test/x.apk"), task, state, emptyList()))
        assertNotNull(WebAgentPrompt.validate(AgentAction(ActionType.NAVIGATE, url = "javascript:alert(1)"), task, state, emptyList()))
    }

    @Test fun repeatedActionOnSamePageIsRejected() {
        val a = AgentAction(ActionType.CLICK, targetId = 1)
        val hist = listOf(WebAgentPrompt.historyEntry(a, state.url))
        assertNotNull(WebAgentPrompt.validate(a, task, state, hist))
        assertNull(WebAgentPrompt.validate(a, task, state.copy(url = "https://start.test/other"), hist))   // other page: fine
        assertNull(WebAgentPrompt.validate(AgentAction(ActionType.WAIT, waitSeconds = 5), task, state,
            listOf(WebAgentPrompt.historyEntry(AgentAction(ActionType.WAIT, waitSeconds = 5), state.url))))  // waiting may repeat
    }

    @Test fun waitIsClamped() {
        assertEquals(25, WebAgentPrompt.normalize(AgentAction(ActionType.WAIT, waitSeconds = 300)).waitSeconds)
        assertEquals(5, WebAgentPrompt.normalize(AgentAction(ActionType.WAIT)).waitSeconds)
    }

    @Test fun extractTextReadsCandidateParts() {
        val body = """{"candidates":[{"content":{"parts":[{"text":"{\"action\":\"DONE\"}"}]},"finishReason":"STOP"}]}"""
        assertEquals("{\"action\":\"DONE\"}", WebAgentPrompt.extractText(body))
    }

    @Test fun blockedPromptThrows() {
        try { WebAgentPrompt.extractText("""{"promptFeedback":{"blockReason":"SAFETY"}}"""); throw AssertionError("no throw") }
        catch (e: BrainException) { assertTrue(e.message!!.contains("SAFETY")) }
    }

    @Test fun requestIsJsonModeWithSchema() {
        val g = WebAgentPrompt.requestBody("hi").getJSONObject("generationConfig")
        assertEquals("application/json", g.getString("responseMimeType")); assertTrue(g.has("responseSchema"))
    }

    @Test fun replyBudgetLeavesRoomForThinking() {
        assertTrue(WebAgentPrompt.requestBody("hi").getJSONObject("generationConfig").getInt("maxOutputTokens") >= 8192)
    }
}
