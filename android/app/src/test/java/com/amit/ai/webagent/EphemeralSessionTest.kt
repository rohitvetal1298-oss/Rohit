package com.amit.ai.webagent

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EphemeralSessionTest {
    @Test fun wipesAfterNormalEndings() {
        assertTrue(EphemeralSession.shouldWipeAfter(WebAgentResult.Success("ok", null, "https://a.test")))
        assertTrue(EphemeralSession.shouldWipeAfter(WebAgentResult.Failure("x")))
        assertTrue(EphemeralSession.shouldWipeAfter(null))              // crashed or cancelled
    }

    @Test fun keepsSessionWhileUserStillHasToAct() {
        assertFalse(EphemeralSession.shouldWipeAfter(WebAgentResult.NeedsApkConfirmation("a.apk", 10, "https://a.test/a.apk")))
        assertFalse(EphemeralSession.shouldWipeAfter(WebAgentResult.NeedsUserInput("captcha", "https://a.test")))
    }
}
