package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebAgentUrlsTest {
    @Test fun detectsDirectFileUrls() {
        assertTrue(WebAgentUrls.isFileUrl("https://x.test/a/b/Report.PDF"))
        assertTrue(WebAgentUrls.isFileUrl("https://x.test/app.apk?token=1#frag"))
        assertTrue(WebAgentUrls.isFileUrl("https://x.test/f.docx"))
        assertTrue(WebAgentUrls.isFileUrl("https://x.test/f.zip"))
    }

    @Test fun ignoresNormalPages() {
        assertFalse(WebAgentUrls.isFileUrl("https://x.test/page.html"))
        assertFalse(WebAgentUrls.isFileUrl("https://x.test/get?file=a.pdf"))   // ext only in the query
        assertFalse(WebAgentUrls.isFileUrl("https://x.test/pdf"))
    }

    @Test fun unwrapsEvaluateJavascriptStrings() {
        assertEquals("{\"a\":1}", WebAgentUrls.unwrapJsString("\"{\\\"a\\\":1}\""))
        assertNull(WebAgentUrls.unwrapJsString("null"))
        assertNull(WebAgentUrls.unwrapJsString(null))
    }
}
