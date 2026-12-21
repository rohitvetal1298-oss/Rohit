package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LoginPolicyTest {
    @Test fun hostFromInputAcceptsUrlsAndBareHosts() {
        assertEquals("example.com", LoginPolicy.hostFromInput("https://www.Example.com/login?x=1"))
        assertEquals("example.com", LoginPolicy.hostFromInput("example.com/path"))
        assertEquals("accounts.example.com", LoginPolicy.hostFromInput("accounts.example.com"))
        assertNull(LoginPolicy.hostFromInput("   "))
        assertNull(LoginPolicy.hostFromInput("localhost"))
        assertNull(LoginPolicy.hostFromInput("not a site"))
    }

    @Test fun savedLoginIsUsedOnlyOnHttpsAndExactHost() {
        assertTrue(LoginPolicy.canUse("example.com", "https://example.com/login"))
        assertTrue(LoginPolicy.canUse("example.com", "https://www.example.com/login"))
        assertFalse("plain http must never receive a password", LoginPolicy.canUse("example.com", "http://example.com/login"))
        assertFalse("look-alike prefix", LoginPolicy.canUse("example.com", "https://example.com.evil.test/login"))
        assertFalse("look-alike suffix", LoginPolicy.canUse("example.com", "https://notexample.com/login"))
        assertFalse("another subdomain needs its own saved login", LoginPolicy.canUse("example.com", "https://accounts.example.com/login"))
        assertFalse(LoginPolicy.canUse("example.com", "about:blank"))
    }

    @Test fun maskingNeverRevealsTheMiddle() {
        assertEquals("a***@gmail.com", LoginPolicy.maskUser("amit.sharma@gmail.com"))
        assertEquals("9***0", LoginPolicy.maskUser("9876543210"))
        assertEquals("***", LoginPolicy.maskUser("ab"))
    }

    @Test fun credentialsToStringHidesThePassword() {
        val c = LoginCredentials("example.com", "amit@x.com", "S3cret!pw")
        assertFalse(c.toString().contains("S3cret"))
        assertTrue(c.toString().contains("***"))
        assertEquals("S3cret!pw", c.password())
    }

    @Test fun neverRetriesAPasswordTheSiteRejected() {
        assertEquals(LoginPolicy.LoginStep.FILL, LoginPolicy.nextStep(0, false))
        assertEquals(LoginPolicy.LoginStep.FILL, LoginPolicy.nextStep(1, false))     // username step done, password step next
        assertEquals(LoginPolicy.LoginStep.GIVE_UP_WRONG_PASSWORD, LoginPolicy.nextStep(1, true))
        assertEquals(LoginPolicy.LoginStep.GIVE_UP_TOO_MANY, LoginPolicy.nextStep(LoginPolicy.MAX_ATTEMPTS_PER_TASK, false))
    }

    @Test fun fillScriptEscapesAwkwardPasswordsAndHasNoTemplateLeftovers() {
        val js = LoginScript.fillScript("a@b.c", "pa\"ss'</script>\\n")
        assertTrue(js.contains("\"pa\\\"ss'<\\/script>\\\\n\"") || js.contains("pa\\\"ss"))
        assertFalse("every Kotlin template must be resolved", js.contains("\$SUBMIT_ATTR"))
        assertTrue(js.contains("data-jarvis-submit"))
        assertFalse("the submit script carries no credentials", LoginScript.SUBMIT_SCRIPT.contains("pa"))
    }

    @Test fun parsesFillAnswers() {
        assertEquals(LoginOutcome.PASSWORD_SUBMITTED, LoginScript.parseFill("PASSWORD_READY"))
        assertEquals(LoginOutcome.USERNAME_SUBMITTED, LoginScript.parseFill("USERNAME_READY"))
        assertEquals(LoginOutcome.UNSAFE_FORM, LoginScript.parseFill("UNSAFE_FORM"))
        assertEquals(LoginOutcome.NO_FORM, LoginScript.parseFill("NO_FORM"))
        assertNull(LoginScript.parseFill(null))
    }
}

class SessionKeeperTest {
    @Test fun parsesACookieHeader() {
        assertEquals(listOf("sid" to "abc", "t" to "x=y"), SessionKeeper.parse(" sid=abc; t=x=y; ;junk; =novalue"))
        assertTrue(SessionKeeper.parse(null).isEmpty())
    }
    @Test fun mergeLetsTheWwwCookieWin() {
        assertEquals(mapOf("a" to "2", "b" to "1"), SessionKeeper.merge(listOf("a" to "1", "b" to "1"), listOf("a" to "2")).toMap())
    }
    @Test fun setCookieLineIsSecureAndHostPrefixSafe() {
        val l = SessionKeeper.setCookieLine("example.com", "sid", "v")
        assertTrue(l.contains("Domain=example.com") && l.contains("Secure") && l.contains("Max-Age="))
        assertFalse("__Host- cookies must not have a Domain", SessionKeeper.setCookieLine("example.com", "__Host-s", "v").contains("Domain="))
    }
}
