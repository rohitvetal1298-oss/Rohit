package com.amit.ai.webagent

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebAgentModelsTest {
    @Test fun actionParsesPlainJson() {
        val a = AgentAction.fromJson("""{"action":"CLICK","targetId":3,"url":null,"waitSeconds":null,"extractedValue":null,"reason":"Get link"}""")!!
        assertEquals(ActionType.CLICK, a.action); assertEquals(3, a.targetId); assertNull(a.url)
        assertEquals("CLICK(3)", a.describe())
    }

    @Test fun actionToleratesCodeFenceAndLowercase() {
        val a = AgentAction.fromJson("```json\n{\"action\":\"wait\",\"waitSeconds\":12,\"reason\":\"timer\"}\n```")!!
        assertEquals(ActionType.WAIT, a.action); assertEquals(12, a.waitSeconds); assertEquals("WAIT(12s)", a.describe())
    }

    @Test fun unknownOrMissingActionIsNull() {
        assertNull(AgentAction.fromJson("""{"action":"FLY"}"""))
        assertNull(AgentAction.fromJson("no json here"))
    }

    @Test fun pageStateRoundTrips() {
        val s = DistilledPageState("https://x.test", "T", "hello",
            listOf(WebElement(1, "a", "Download", "https://x.test/a.pdf", "a.btn")),
            listOf("https://x.test/a.pdf"), activeTimersDetected = true, possibleCaptcha = false)
        assertEquals(s, DistilledPageState.fromJson(JSONObject(s.toJson().toString())))
    }

    @Test fun targetTypeDefaultsToAuto() {
        assertEquals(TargetType.AUTO, TargetType.parse("nonsense")); assertEquals(TargetType.FILE, TargetType.parse("file"))
    }

    @Test fun resultJsonHasStatus() {
        assertEquals("success", WebAgentResult.Success("ok", "/p", "u").toJson().getString("status"))
        assertTrue(WebAgentResult.NeedsUserInput("captcha", "u").toJson().has("reason"))
    }
}
