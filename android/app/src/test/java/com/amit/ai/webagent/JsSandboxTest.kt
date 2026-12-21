package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class JsSandboxTest {
    private val good = """(function(){var a=document.querySelectorAll('a,button');for(var i=0;i<a.length;i++){if(/download/i.test(a[i].textContent)){return JSON.stringify({kind:'element',selector:'#dl'});}}return JSON.stringify({kind:'none',reason:'x'});})()"""

    @Test fun acceptsAPlainReadOnlyIife() {
        assertNull(JsSandbox.validate(good))
        assertNull(JsSandbox.validate("$good;"))
        assertNull(JsSandbox.validate("(()=>{return JSON.stringify({kind:'none',reason:'r'});})()"))
    }

    @Test fun rejectsNonIifeAndHugeScripts() {
        assertNotNull(JsSandbox.validate(""))
        assertNotNull(JsSandbox.validate("document.title"))
        assertNotNull(JsSandbox.validate("function(){return 1;}"))
        assertNotNull(JsSandbox.validate("(function(){return 'a'.repeat(1);})() + 1"))
        assertNotNull(JsSandbox.validate("(function(){return '" + "a".repeat(3000) + "';})()"))
    }

    @Test fun rejectsEveryForbiddenFeature() {
        val bad = listOf(
            "document.cookie", "var c = document .cookie;", "localStorage.clear()", "sessionStorage.setItem('a','b')", "indexedDB.open('x')",
            "eval('1')", "new Function('return 1')()", "Function('return 1')()", "(function(){}).constructor('x')",
            "fetch('https://evil.test')", "new XMLHttpRequest()", "new WebSocket('wss://x')", "navigator.sendBeacon('u')",
            "setTimeout(function(){},10)", "await x", "Promise.resolve(1)", "x.then(function(){})",
            "Reflect.get(window,'a')", "window['coo'+'kie']", "document['cookie']", "globalThis.a",
            "window.open('https://x')", "location.href='https://x'", "location = 'https://x'", "location.assign('https://x')",
            "a.click()", "form.submit()", "document.write('x')", "el.innerHTML = 'x'",
            "while(true){}", "for(;;){}", "navigator.clipboard.readText()", "\\u0065val('1')")
        for (b in bad) {
            val script = "(function(){ $b; return JSON.stringify({kind:'none',reason:'r'}); })()"
            assertNotNull("must be rejected: $b", JsSandbox.validate(script))
        }
    }

    @Test fun comparisonsAndCookieClassSelectorsStayAllowed() {
        assertNull(JsSandbox.validate("(function(){var x=location.href==='a';var b=document.querySelector('.cookie-banner');return JSON.stringify({kind:'none',reason:String(x)+String(!!b)});})()"))
    }

    @Test fun wrapShadowsDangerousNamesAndCatchesErrors() {
        val w = JsSandbox.wrap(good)
        assertTrue(w.contains("function(fetch,XMLHttpRequest,WebSocket,EventSource,localStorage,sessionStorage,indexedDB,eval,Function,setTimeout,setInterval,open)"))
        assertTrue(w.contains("catch(e)"))
        assertTrue(w.contains(".substring(0,${JsSandbox.MAX_RESULT_CHARS})"))
        assertTrue(w.contains(good))
    }

    @Test fun parsesAllFindingKinds() {
        assertEquals(JsFinding.Element("#dl"), JsSandbox.parseFinding("""{"kind":"element","selector":"#dl"}"""))
        assertEquals(JsFinding.Link("https://a.test/x.pdf"), JsSandbox.parseFinding("""{"kind":"link","url":"https://a.test/x.pdf"}"""))
        assertEquals(JsFinding.Data("KEY-123"), JsSandbox.parseFinding("""{"kind":"data","text":"KEY-123"}"""))
        assertEquals(JsFinding.Data("plain text answer"), JsSandbox.parseFinding("plain text answer"))
        assertTrue(JsSandbox.parseFinding("""{"kind":"none","reason":"nothing"}""") is JsFinding.None)
    }

    @Test fun badFindingsBecomeNone() {
        for (raw in listOf(null, "", "null", "undefined", "[object Object]",
            """{"kind":"element","selector":""}""", """{"kind":"link","url":"javascript:alert(1)"}""",
            """{"kind":"link","url":"intent://x"}""", """{"kind":"data","text":" "}""", """{"kind":"weird"}"""))
            assertTrue("$raw", JsSandbox.parseFinding(raw) is JsFinding.None)
    }

    @Test fun samePageDetectsNoProgress() {
        val el = WebElement(1, "button", "Get link", null, "button")
        val a = DistilledPageState("https://a.test/", "T", "text", listOf(el), emptyList(), false, false)
        assertTrue(JsSandbox.samePage(a, a.copy()))
        assertTrue(!JsSandbox.samePage(a, a.copy(url = "https://a.test/2")))
        assertTrue(!JsSandbox.samePage(a, a.copy(visibleTextSummary = "other")))
        assertTrue(!JsSandbox.samePage(a, a.copy(mediaLinks = listOf("https://a.test/f.pdf"))))
    }

    @Test fun helperPromptParsingAndBody() {
        assertEquals("(function(){})()", JsHelperPrompt.extractScript("""{"script":"(function(){})()"}"""))
        assertEquals("(function(){})()", JsHelperPrompt.extractScript("```js\n(function(){})()\n```"))
        assertNull(JsHelperPrompt.extractScript("sorry, I cannot"))
        val body = JsHelperPrompt.requestBody("hi")
        assertEquals("application/json", body.getJSONObject("generationConfig").getString("responseMimeType"))
        assertTrue(JsHelperPrompt.SYSTEM_PROMPT.contains("SECURITY"))
    }
}
