package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Test

class UserAgentPolicyTest {
    private val fb = "FALLBACK Chrome/1"

    @Test fun stripsTheWebViewMarkersButKeepsTheRealChromeVersion() {
        val real = "Mozilla/5.0 (Linux; Android 14; moto g45 5G Build/U1UK34.7; wv) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36"
        assertEquals("Mozilla/5.0 (Linux; Android 14; moto g45 5G Build/U1UK34.7) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/131.0.6778.135 Mobile Safari/537.36", UserAgentPolicy.clean(real, fb))
    }

    @Test fun fallsBackWhenTheDeviceGivesNothingUsable() {
        assertEquals(fb, UserAgentPolicy.clean(null, fb))
        assertEquals(fb, UserAgentPolicy.clean("  ", fb))
        assertEquals(fb, UserAgentPolicy.clean("SomethingElse/1.0", fb))
    }
}
