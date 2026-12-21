package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VisualEyeTest {
    private val frame = VisualFrame("AAAA", 720, 1466)
    private fun page(visual: Boolean = true, els: List<WebElement> = emptyList(), media: List<String> = emptyList(),
                     captcha: Boolean = false, text: String = "", url: String = "https://a.test/") =
        DistilledPageState(url, "T", text, els, media, false, captcha, visual)

    @Test fun neededOnlyWhenNothingIsActionableButAVisualExists() {
        assertTrue(VisualEye.needed(page()))
        assertFalse(VisualEye.needed(page(visual = false)))
        assertFalse(VisualEye.needed(page(els = listOf(WebElement(1, "a", "Go", null, "a")))))
        assertFalse(VisualEye.needed(page(media = listOf("https://a.test/x.pdf"))))
        assertFalse(VisualEye.needed(page(captcha = true)))
        assertFalse(VisualEye.needed(page(url = "about:blank")))
        assertFalse(VisualEye.needed(page(text = "PAGE_ERROR: -2 net::ERR")))
        assertFalse(VisualEye.needed(page(text = "DISTILL_ERROR: no result")))
    }

    @Test fun tapBecomesFractionsOfTheFrame() {
        val f = VisualEye.parseFinding("""{"kind":"TAP","x":360,"y":733,"label":"Download","reason":"r"}""", frame) as VisualFinding.Tap
        assertEquals(0.5, f.fx, 0.001); assertEquals(0.5, f.fy, 0.001); assertEquals("Download", f.label)
    }

    @Test fun badOrOutOfFrameAnswersAreNone() {
        for (r in listOf("sorry", """{"kind":"TAP","x":900,"y":10,"label":"x","reason":"r"}""", """{"kind":"TAP","x":-3,"y":10,"reason":"r"}""",
            """{"kind":"TAP","reason":"r"}""", """{"kind":"TEXT","text":" ","reason":"r"}""", """{"kind":"NONE","reason":"captcha"}"""))
            assertTrue(r, VisualEye.parseFinding(r, frame) is VisualFinding.None)
    }

    @Test fun textAnswerIsKept() {
        assertEquals(VisualFinding.Text("KEY-42"), VisualEye.parseFinding("```json\n{\"kind\":\"TEXT\",\"text\":\"KEY-42\",\"reason\":\"r\"}\n```", frame))
    }

    @Test fun requestCarriesTheImageAndTheSecurityRule() {
        val task = WebAgentTask("https://a.test/", "get the key", TargetType.KEY)
        val body = VisualEye.requestBody(VisualEye.userPrompt(task, page(), frame), frame)
        val parts = body.getJSONArray("contents").getJSONObject(0).getJSONArray("parts")
        assertEquals("image/jpeg", parts.getJSONObject(0).getJSONObject("inlineData").getString("mimeType"))
        assertEquals("AAAA", parts.getJSONObject(0).getJSONObject("inlineData").getString("data"))
        assertTrue(VisualEye.SYSTEM_PROMPT.contains("SECURITY"))
        assertTrue(VisualEye.MAX_WIDTH <= 720)
    }

    @Test fun tapScriptUsesDotDecimalsAndClampsToTheViewport() {
        val s = VisualEye.tapScript(0.5, 1.7)
        assertTrue(s.contains("})(0.5000, 1.0000)"))
    }
}
