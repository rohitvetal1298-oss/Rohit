package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The saved-login step of the loop, with fake hands / brain (no WebView, no Gemini, no Keystore). */
class LoginRunnerTest {
    private val loginUrl = "https://site.test/login"
    private val homeUrl = "https://site.test/home"

    private fun page(url: String, text: String = "t", form: Boolean = false, els: List<WebElement> = emptyList()) =
        DistilledPageState(url, "T", text, els, emptyList(), false, false, loginFormVisible = form)

    private class Creds(val c: LoginCredentials?) : CredentialSource { override fun forUrl(url: String) = c?.takeIf { LoginPolicy.canUse(it.host, url) } }

    /** [onFill] decides what the "website" does after the login is typed. */
    private class Hands(var current: PageStep, val onFill: (Hands) -> LoginOutcome) : WebHands {
        class PageStep(val state: DistilledPageState)
        val fills = ArrayList<String>()
        override suspend fun loadUrl(url: String) = current.state
        override suspend fun clickElementById(id: Int) = current.state
        override suspend fun waitAndDistill(seconds: Int) = current.state
        override suspend fun distillCurrentPage() = current.state
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String) = DownloadOutcome(url, null, false)
        override suspend fun fillLogin(credentials: LoginCredentials): LoginOutcome { fills += credentials.username; return onFill(this) }
        override fun destroy() {}
    }

    private class Brain(val script: (DistilledPageState) -> AgentAction) : WebBrain {
        val seen = ArrayList<DistilledPageState>()
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction { seen += state; return script(state) }
    }

    private val task = WebAgentTask("https://site.test/login", "read my dashboard", TargetType.DATA)
    private val creds = Creds(LoginCredentials("site.test", "amit@x.com", "pw-secret"))

    @Test fun fillsTheSavedLoginWithoutAskingTheBrainAndThenContinues() = runBlocking {
        val logged = Hands(Hands.PageStep(page(loginUrl, form = true))) { h -> h.current = Hands.PageStep(page(homeUrl, "Welcome Amit")); LoginOutcome.PASSWORD_SUBMITTED }
        val brain = Brain { s -> AgentAction(ActionType.EXTRACT_DATA, extractedValue = s.visibleTextSummary, reason = "read") }
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(task, logged, brain, log = { logs += it }, credentials = creds)
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals(listOf("amit@x.com"), logged.fills)
        assertEquals("the Brain only ever saw the page AFTER the login", listOf(homeUrl), brain.seen.map { it.url })
        assertTrue(logs.any { it.contains("Login |") && it.contains("a***@x.com") })
        assertFalse("the password must never reach a log line", logs.any { it.contains("pw-secret") })
    }

    @Test fun passwordIsNeverPartOfWhatTheBrainSees() = runBlocking {
        val hands = Hands(Hands.PageStep(page(homeUrl, "Welcome pw-secret?"))) { LoginOutcome.NO_FORM }
        val brain = Brain { AgentAction(ActionType.DONE, extractedValue = "x") }
        WebAgentRunner.run(task, hands, brain, credentials = creds)
        val json = brain.seen.first().toJson().toString()
        assertTrue("Brain learns only that a saved login exists", json.contains("\"savedLoginAvailable\":true"))
        assertFalse(json.contains("amit@x.com"))
    }

    @Test fun aRejectedPasswordHandsOverToTheUserInsteadOfRetrying() = runBlocking {
        val hands = Hands(Hands.PageStep(page(loginUrl, form = true))) { LoginOutcome.PASSWORD_SUBMITTED }    // page stays on the login form
        val r = WebAgentRunner.run(task, hands, Brain { AgentAction(ActionType.WAIT, waitSeconds = 1) }, credentials = creds)
        assertEquals("exactly one attempt: no account lock-out", 1, hands.fills.size)
        assertTrue(r.toString(), r is WebAgentResult.NeedsUserInput && (r as WebAgentResult.NeedsUserInput).reason.contains("not accepted"))
    }

    @Test fun twoStepLoginFillsUsernameThenPassword() = runBlocking {
        var stage = 0
        val hands = Hands(Hands.PageStep(page(loginUrl, form = true))) { h ->
            stage++
            if (stage == 1) { h.current = Hands.PageStep(page("https://site.test/password", form = true)); LoginOutcome.USERNAME_SUBMITTED }
            else { h.current = Hands.PageStep(page(homeUrl, "Welcome")); LoginOutcome.PASSWORD_SUBMITTED }
        }
        val r = WebAgentRunner.run(task, hands, Brain { s -> AgentAction(ActionType.DONE, extractedValue = s.visibleTextSummary) }, credentials = creds)
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals(2, hands.fills.size)
    }

    @Test fun aFormThatPostsElsewhereStopsTheTaskAndTypesNothingMore() = runBlocking {
        val hands = Hands(Hands.PageStep(page(loginUrl, form = true))) { LoginOutcome.UNSAFE_FORM }
        val r = WebAgentRunner.run(task, hands, Brain { AgentAction(ActionType.WAIT, waitSeconds = 1) }, credentials = creds)
        assertTrue(r is WebAgentResult.NeedsUserInput && (r as WebAgentResult.NeedsUserInput).reason.contains("different website"))
        assertEquals(1, hands.fills.size)
    }

    @Test fun noSavedLoginMeansTheOldBehaviourAskUser() = runBlocking {
        val hands = Hands(Hands.PageStep(page(loginUrl, form = true))) { LoginOutcome.PASSWORD_SUBMITTED }
        val r = WebAgentRunner.run(task, hands, Brain { AgentAction(ActionType.ASK_USER, reason = "login needed") }, credentials = Creds(null))
        assertEquals(WebAgentResult.NeedsUserInput("login needed", loginUrl), r)
        assertTrue(hands.fills.isEmpty())
    }

    @Test fun savedLoginForAnotherSiteIsNeverUsed() = runBlocking {
        val hands = Hands(Hands.PageStep(page("https://evil.test/login", form = true))) { LoginOutcome.PASSWORD_SUBMITTED }
        val r = WebAgentRunner.run(task.copy(startUrl = "https://evil.test/login"), hands, Brain { AgentAction(ActionType.ASK_USER, reason = "login") }, credentials = creds)
        assertTrue(hands.fills.isEmpty()); assertTrue(r is WebAgentResult.NeedsUserInput)
    }

    @Test fun theBrainCannotChooseLogin() {
        val s = page(loginUrl, form = true)
        assertTrue(WebAgentPrompt.validate(AgentAction(ActionType.LOGIN), task, s, emptyList())!!.contains("LOGIN"))
        assertFalse(ActionType.BRAIN_CHOICES.contains(ActionType.LOGIN))
        assertFalse(WebAgentPrompt.requestBody("x").toString().contains("\"LOGIN\""))
    }
}
