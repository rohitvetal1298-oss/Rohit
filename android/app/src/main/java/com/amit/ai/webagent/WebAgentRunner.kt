package com.amit.ai.webagent

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull

/** Outcome of a file download started by the page (download trap) or by the agent (DOWNLOAD_URL). */
data class DownloadOutcome(
    val url: String, val path: String?, val completed: Boolean, val error: String? = null,
    /** True when the file was already saved earlier and was not downloaded again. */
    val duplicate: Boolean = false,
    /** Clean file name (no timestamp prefix) and the MIME type the server reported, when known. */
    val fileName: String? = null, val mime: String? = null,
    /** True when this is an APK that was NOT downloaded because the user has not confirmed it yet. [sizeBytes] = -1 if unknown. */
    val needsApkConfirmation: Boolean = false, val sizeBytes: Long = -1L,
)

/** The "hands" as the loop sees them. [HeadlessWebEngine] is the real one; tests use a fake. */
interface WebHands {
    suspend fun loadUrl(url: String): DistilledPageState
    suspend fun clickElementById(id: Int): DistilledPageState
    suspend fun waitAndDistill(seconds: Int): DistilledPageState
    suspend fun distillCurrentPage(): DistilledPageState
    /** File download triggered by the page since the last call (waits for it to finish), or null. */
    suspend fun takeDownload(): DownloadOutcome?
    suspend fun downloadUrl(url: String): DownloadOutcome
    /** Full visible text of the current page (for complete answers); null when the hands cannot provide it. */
    suspend fun fullVisibleText(): String? = null
    /**
     * Human handoff: shows the live page to the user (CAPTCHA / login) and suspends until they tap Done / Resume,
     * cancel, or time out. Default = unsupported, so the task simply ends with NeedsUserInput.
     */
    suspend fun requestHandoff(reason: String, url: String): HandoffOutcome = HandoffOutcome.UNSUPPORTED
    /**
     * Phase 4 last resort: runs one Gemini-written helper script in the sandbox (5 s timeout) and returns what it located.
     * An element is already tagged `data-jarvis-id=[JsSandbox.TAG_ID]` so it can be clicked with [clickElementById].
     */
    suspend fun runSandboxedHelper(script: String): JsFinding = JsFinding.None("not supported by these hands")
    /**
     * Saved logins: types the user's saved username / password into the visible login form and submits it, then waits for any
     * navigation it causes. The caller distills the page afterwards. Default = unsupported (tests, no WebView).
     */
    suspend fun fillLogin(credentials: LoginCredentials): LoginOutcome = LoginOutcome.UNSUPPORTED
    /**
     * Phase 4 Visual Eye: one low-res screenshot (<= 720 px wide, images switched on only for this moment, bitmap recycled
     * before returning), or null when it cannot be taken. Default = unsupported.
     */
    suspend fun captureVisualFrame(): VisualFrame? = null
    /** TYPE: types [text] into a search box / form field (never a password) and submits when asked. Default = unsupported. */
    suspend fun typeIntoElement(id: Int, text: String, submit: Boolean): StepResult = StepResult(distillCurrentPage(), "UNSUPPORTED")
    /** SCROLL: one screen down. Note "END" = already at the bottom. */
    suspend fun scrollDown(): StepResult = StepResult(distillCurrentPage(), "UNSUPPORTED")
    /** BACK: one step back in the browsing history. Note "NO_HISTORY" = nothing to go back to. */
    suspend fun goBack(): StepResult = StepResult(distillCurrentPage(), "UNSUPPORTED")
    /** Visual Eye: clicks at a fraction (0..1) of the viewport, waits for any navigation and distills again. */
    suspend fun tapAtFraction(fx: Double, fy: Double): DistilledPageState = distillCurrentPage()
    fun destroy()
}

/** The "brain" as the loop sees it. [WebAgentBrain] is the real one. */
interface WebBrain {
    suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction
    /** Phase 4 last resort: one small validated IIFE that locates the target, or null. Default = not supported. */
    suspend fun proposeScript(task: WebAgentTask, state: DistilledPageState, history: List<String>): String? = null
    /** Phase 4 Visual Eye: Gemini Vision looks at one screenshot and answers with a tap, some text, or nothing. Default = null. */
    suspend fun askVision(task: WebAgentTask, state: DistilledPageState, frame: VisualFrame): VisualFinding? = null
}

/** The Observe -> Think -> Act -> Repeat loop. Pure Kotlin: no Android classes, fully unit-testable. */
object WebAgentRunner {
    /** Real tasks (find the right page, search, open, read) need more than a handful of steps. */
    const val HARD_MAX_STEPS = 30
    /** One Brain decision may try several keys / models / retries (each HTTP call allows up to 30 s), and 3.x models think for a while. */
    const val BRAIN_TIMEOUT_MS = 75_000L
    /** Sandbox helper script and Visual Eye (a screenshot upload is slower). */
    const val HELPER_TIMEOUT_MS = 90_000L

    suspend fun run(
        task: WebAgentTask,
        hands: WebHands,
        brain: WebBrain,
        onProgress: (step: Int, max: Int, message: String) -> Unit = { _, _, _ -> },
        log: (String) -> Unit = {},
        verifier: WebMissionVerifier? = null,
        playbook: DomainPlaybook? = null,
        credentials: CredentialSource? = null,
    ): WebAgentResult {
        val max = task.maxSteps.coerceIn(1, HARD_MAX_STEPS)
        // Domain playbook: a remembered winning click/wait sequence for this site is replayed without asking the Brain.
        val host = DomainPlaybook.hostOf(task.startUrl)
        val saved = playbook?.get(host, task.targetType)
        var pbIndex = 0
        var pbUsed = false
        var pbBroken = false
        val learned = ArrayList<PlaybookStep>()          // CLICK / WAIT steps done in this run, saved if the run succeeds
        var typed = false                                // a TYPE step was done: the click sequence depends on typed text, so it is not saved as a playbook
        var lastMemo: String? = null                     // the Brain's latest progress notes, reported if the run ends without a result
        fun finish(r: WebAgentResult): WebAgentResult {
            if (playbook != null && host.isNotEmpty()) {
                val ok = r is WebAgentResult.Success && !r.duplicate
                if (pbUsed) { playbook.markUsed(host, task.targetType, ok); log("[JarvisWebAgent] Playbook | $host used, result ok=$ok") }
                else if (ok && !typed && learned.any { it.kind == PlaybookStep.CLICK }) { playbook.save(host, task.targetType, learned); log("[JarvisWebAgent] Playbook | saved ${learned.size} step(s) for $host") }
            }
            return r
        }
        val history = ArrayList<String>()            // rolling "ACTION @ url" list; the Brain sees the last 5
        var rejection: String? = null                // last verifier rejection, reported if the run never succeeds
        try {
            onProgress(0, max, "Opening ${task.startUrl}")
            var state = hands.loadUrl(task.startUrl)

            var step = 0
            var limit = max                              // a finished handoff does not use up a step
            var handoffs = 0
            var clearedHost: String? = null              // host where the user already solved a captcha / login
            var domFailures = 0                          // clicks that changed nothing / rejected answers on the current page
            var visualRuns = 0                           // Visual Eye screenshots used in this task (max VisualEye.MAX_RUNS_PER_TASK)
            var helperRuns = 0                           // sandboxed helper scripts used in this task (max JsSandbox.MAX_RUNS_PER_TASK)
            var loginAttempts = 0                        // saved-login fills in this task (max LoginPolicy.MAX_ATTEMPTS_PER_TASK)
            var passwordSubmittedHost: String? = null    // host where a saved password was already submitted in this task
            while (step < limit) {
                step++
                if (!HandoffPolicy.captchaStillBlocks(clearedHost, state) && state.possibleCaptcha) state = state.copy(possibleCaptcha = false)
                // A click (or the first load) may have ended in a file instead of a page.
                hands.takeDownload()?.let { dl ->
                    apkAsk(dl, log)?.let { return it }
                    if (dl.path != null) {
                        log("[JarvisWebAgent] Step $step | Download: ${dl.path} completed=${dl.completed}")
                        when (val s = settleDownload(dl, state.url, "File downloaded.", verifier, log)) {
                            is Settled.Final -> return finish(s.result)
                            is Settled.Rejected -> { history += "DOWNLOAD_REJECTED(${s.reason}) @ ${state.url}"; rejection = s.reason }
                        }
                    } else history += "DOWNLOAD_FAILED(${dl.error}) @ ${state.url}"
                }

                onProgress(step, limit, "Analysing ${state.title.ifBlank { state.url }.take(40)}")
                // Saved logins: a login form is on screen and the user saved a login for exactly this https site -> the loop fills it
                // itself (no Brain call, the password never leaves the app). A second password form after a submit = rejected: stop, no retries.
                var loginAction: AgentAction? = null
                val savedLogin = if (credentials != null && !state.possibleCaptcha) credentials.forUrl(state.url) else null
                if (savedLogin != null) {
                    state = state.copy(savedLoginAvailable = true)
                    if (state.loginFormVisible) {
                        val host = DomainPlaybook.hostOf(state.url)
                        loginAction = when (LoginPolicy.nextStep(loginAttempts, passwordSubmittedHost == host)) {
                            LoginPolicy.LoginStep.FILL -> AgentAction(ActionType.LOGIN, reason = "saved login for ${savedLogin.host}")
                            LoginPolicy.LoginStep.GIVE_UP_WRONG_PASSWORD ->
                                AgentAction(ActionType.ASK_USER, reason = "login: the saved password for ${savedLogin.host} was not accepted (or the site wants more). Please log in yourself, and update the saved login in Settings")
                            LoginPolicy.LoginStep.GIVE_UP_TOO_MANY ->
                                AgentAction(ActionType.ASK_USER, reason = "login: could not complete the sign-in on ${savedLogin.host} with the saved login")
                        }
                    }
                }
                var scripted: AgentAction? = null
                if (saved != null && loginAction == null && !pbBroken && pbIndex < saved.steps.size && !state.possibleCaptcha) {
                    val ps = saved.steps[pbIndex]
                    scripted = when (ps.kind) {
                        PlaybookStep.WAIT -> AgentAction(ActionType.WAIT, waitSeconds = ps.waitSeconds, reason = "playbook")
                        PlaybookStep.CLICK -> DomainPlaybook.match(ps, state.interactiveElements)?.let { AgentAction(ActionType.CLICK, targetId = it.id, reason = "playbook: '${ps.text}'") }
                        else -> null
                    }
                    if (scripted != null) { pbIndex++; pbUsed = true }
                    else { pbBroken = true; log("[JarvisWebAgent] Step $step | Playbook miss | '${ps.text}' not on ${state.url}; asking the Brain instead") }
                }
                var helperAction: AgentAction? = null
                if (scripted == null && loginAction == null && domFailures >= JsSandbox.TRIGGER_FAILURES && helperRuns < JsSandbox.MAX_RUNS_PER_TASK && !state.possibleCaptcha) {
                    helperRuns++
                    domFailures = 0
                    log("[JarvisWebAgent] Sandbox | DOM clicking/extraction failed ${JsSandbox.TRIGGER_FAILURES}x on ${state.url}; last-resort helper script $helperRuns/${JsSandbox.MAX_RUNS_PER_TASK}")
                    onProgress(step, limit, "Trying a helper script to find the target")
                    helperAction = runSandboxHelper(task, hands, brain, history, state, log)
                    if (helperAction == null) history += "SANDBOX_JS_FOUND_NOTHING @ ${state.url}"
                }
                var visualAction: AgentAction? = null
                if (scripted == null && loginAction == null && helperAction == null && visualRuns < VisualEye.MAX_RUNS_PER_TASK && VisualEye.needed(state)) {
                    visualRuns++
                    log("[JarvisWebAgent] VisualEye | no actionable element on ${state.url}; low-res screenshot fallback $visualRuns/${VisualEye.MAX_RUNS_PER_TASK}")
                    onProgress(step, limit, "Looking at the page visually")
                    when (val v = runVisualEye(task, hands, brain, state, log)) {
                        is VisualOutcome.Moved -> { history += "VISUAL_TAP(${v.label}) @ ${state.url}"; state = v.state; domFailures = 0; continue }
                        is VisualOutcome.Extract -> visualAction = v.action
                        VisualOutcome.NoResult -> history += "VISUAL_EYE_FOUND_NOTHING @ ${state.url}"
                    }
                }
                val action = loginAction
                    ?: scripted
                    ?: helperAction
                    ?: visualAction
                    ?: withTimeoutOrNull(BRAIN_TIMEOUT_MS) { brain.decide(task, step, history, state) }
                    ?: return noAiFallback(task, hands, "Gemini did not answer within ${BRAIN_TIMEOUT_MS / 1000}s", log)
                        ?: WebAgentResult.Failure("Gemini did not answer within ${BRAIN_TIMEOUT_MS / 1000}s at step $step")
                log("[JarvisWebAgent] Step $step | Action: ${action.describe()} | URL: ${state.url} | ${action.reason}")
                if (scripted != null) log("[JarvisWebAgent] Step $step | Playbook hit | no Gemini call")
                history += WebAgentPrompt.historyEntry(action, state.url)
                action.memo?.let { lastMemo = it }

                when (action.action) {
                    ActionType.CLICK -> {
                        val el = state.interactiveElements.firstOrNull { it.id == action.targetId }
                        val label = el?.text ?: if (action.targetId == JsSandbox.TAG_ID) "the element found by the helper script" else ""
                        if (el != null) learned += PlaybookStep(PlaybookStep.CLICK, el.text, el.tag, el.selectorHint, 0)
                        onProgress(step, limit, "Clicking '${label.take(30)}'")
                        val before = state
                        state = hands.clickElementById(action.targetId!!)
                        domFailures = if (JsSandbox.samePage(before, state)) domFailures + 1 else 0     // a click that changed nothing counts as a DOM failure
                    }
                    ActionType.NAVIGATE -> {
                        onProgress(step, limit, "Following link")
                        state = hands.loadUrl(action.url!!)
                        domFailures = 0
                    }
                    ActionType.WAIT -> {
                        learned += PlaybookStep(PlaybookStep.WAIT, "", "", "", action.waitSeconds ?: 0)
                        onProgress(step, limit, "Waiting ${action.waitSeconds}s for the page timer")
                        state = hands.waitAndDistill(action.waitSeconds!!)
                    }
                    ActionType.DOWNLOAD_URL -> {
                        onProgress(step, limit, "Downloading file")
                        val dl = hands.downloadUrl(action.url!!)
                        apkAsk(dl, log)?.let { return it }
                        if (dl.path != null) {
                            when (val s = settleDownload(dl, state.url, action.reason.ifBlank { "File downloaded." }, verifier, log)) {
                                is Settled.Final -> return finish(s.result)
                                is Settled.Rejected -> { history += "DOWNLOAD_REJECTED(${s.reason}) @ ${state.url}"; rejection = s.reason }
                            }
                        } else history += "DOWNLOAD_FAILED(${dl.error}) @ ${state.url}"     // let the Brain pick another link
                    }
                    ActionType.EXTRACT_DATA, ActionType.DONE -> {
                        val checked = verifier != null && (task.targetType == TargetType.KEY || task.targetType == TargetType.DATA)
                        val problem = if (checked) verifier!!.verifyText(action.extractedValue) else null
                        if (checked) log("[JarvisWebAgent] Verify | ${task.targetType} result ok=${problem == null}${problem?.let { " | $it" } ?: ""}")
                        if (problem != null) {
                            history += "RESULT_REJECTED($problem) @ ${state.url}"
                            rejection = problem
                            domFailures++
                        } else {
                            val fallback = if (action.action == ActionType.DONE) "Done." else "Extracted the requested data."
                            return finish(WebAgentResult.Success(action.reason.ifBlank { fallback }, withFullText(action.extractedValue, task, hands), state.url))
                        }
                    }
                    ActionType.TYPE -> {
                        typed = true
                        val label = state.interactiveElements.firstOrNull { it.id == action.targetId }?.text.orEmpty()
                        onProgress(step, limit, "Typing '${action.text.orEmpty().take(24)}'${if (label.isNotBlank()) " in '${label.take(20)}'" else ""}")
                        val r = hands.typeIntoElement(action.targetId!!, action.text.orEmpty(), action.submit)
                        if (r.note != "OK") { history += "TYPE_FAILED(${r.note}) @ ${state.url}"; domFailures++ }
                        state = r.state
                    }
                    ActionType.SCROLL -> {
                        onProgress(step, limit, "Scrolling down")
                        val r = hands.scrollDown()
                        if (r.note == "END") history += "SCROLL_AT_END_OF_PAGE @ ${state.url}"
                        state = r.state
                    }
                    ActionType.BACK -> {
                        onProgress(step, limit, "Going back")
                        val r = hands.goBack()
                        if (r.note == "NO_HISTORY") history += "BACK_NOT_POSSIBLE @ ${state.url}"
                        state = r.state
                        domFailures = 0
                    }
                    ActionType.LOGIN -> {
                        val c = credentials?.forUrl(state.url)
                        if (c == null) { history += "LOGIN_NOT_POSSIBLE @ ${state.url}"; state = hands.distillCurrentPage() }
                        else {
                            loginAttempts++
                            onProgress(step, limit, "Logging in to ${c.host}")
                            val out = hands.fillLogin(c)
                            log("[JarvisWebAgent] Login | ${c.host} as ${c.maskedUser()} -> $out (password never logged)")
                            when (out) {
                                LoginOutcome.UNSAFE_FORM -> return WebAgentResult.NeedsUserInput(
                                    "The login form on ${c.host} sends the password to a different website, so Jarvis did NOT type the saved password.", state.url)
                                LoginOutcome.PASSWORD_SUBMITTED -> { passwordSubmittedHost = DomainPlaybook.hostOf(state.url); history += "LOGIN_SUBMITTED(${c.host}) @ ${state.url}"; limit++ }
                                LoginOutcome.USERNAME_SUBMITTED -> { history += "LOGIN_USERNAME_SUBMITTED(${c.host}) @ ${state.url}"; limit++ }
                                LoginOutcome.NO_FORM, LoginOutcome.UNSUPPORTED -> { loginAttempts = LoginPolicy.MAX_ATTEMPTS_PER_TASK; history += "LOGIN_FORM_NOT_FOUND @ ${state.url}" }
                            }
                            state = hands.distillCurrentPage()
                        }
                    }
                    ActionType.ASK_USER -> {
                        val why = action.reason.ifBlank { "Need your help to continue." }
                        if (handoffs >= HandoffPolicy.MAX_HANDOFFS) return WebAgentResult.NeedsUserInput(why, state.url)
                        handoffs++
                        log("[JarvisWebAgent] Handoff | paused: $why | ${state.url} | waiting for the user (live WebView moved to the overlay)")
                        onProgress(step, limit, "Waiting for you to finish the verification")
                        when (hands.requestHandoff(why, state.url)) {
                            HandoffOutcome.RESUMED -> {
                                log("[JarvisWebAgent] Handoff | user tapped Done / Resume | continuing in the background")
                                clearedHost = DomainPlaybook.hostOf(state.url)
                                history += "USER_COMPLETED_VERIFICATION @ ${state.url}"
                                limit++
                                state = hands.waitAndDistill(2)
                            }
                            HandoffOutcome.CANCELLED -> { log("[JarvisWebAgent] Handoff | user cancelled"); return WebAgentResult.NeedsUserInput("You cancelled the step: $why", state.url) }
                            HandoffOutcome.TIMED_OUT -> { log("[JarvisWebAgent] Handoff | timed out waiting for the user"); return WebAgentResult.NeedsUserInput("Not completed in time: $why", state.url) }
                            HandoffOutcome.UNSUPPORTED -> return WebAgentResult.NeedsUserInput(why, state.url)
                        }
                    }
                }
            }
            // The very last action (e.g. a "Download" click at the step limit) may still have produced a file.
            hands.takeDownload()?.let { dl ->
                apkAsk(dl, log)?.let { return it }
                if (dl.path != null) {
                    log("[JarvisWebAgent] Final | Download: ${dl.path} completed=${dl.completed}")
                    when (val s = settleDownload(dl, state.url, "File downloaded.", verifier, log)) {
                        is Settled.Final -> return finish(s.result)
                        is Settled.Rejected -> rejection = s.reason
                    }
                }
            }
            return finish(WebAgentResult.Failure("Reached the $max-step limit without finishing. Last page: ${state.url}" +
                (rejection?.let { ". Last verification problem: $it" } ?: "") +
                (lastMemo?.let { ". Progress notes: $it" } ?: "")))
        } catch (e: CancellationException) {
            throw e
        } catch (e: BrainException) {
            // Zero-AI fallback: the page is already open, so when Gemini is out of quota / cooling down a DATA or AUTO task still
            // returns the page's own visible text instead of failing (FILE / KEY / IMAGE need the Brain to find the target).
            return noAiFallback(task, hands, e.message ?: "Gemini error", log) ?: WebAgentResult.Failure(e.message ?: "Gemini error")
        } catch (e: Exception) {
            return WebAgentResult.Failure("${e.javaClass.simpleName}: ${e.message}")
        }
    }

    /**
     * Phase 4 · last resort. Asks the Brain for ONE small validated script, runs it in the sandbox and turns what it
     * located into an ordinary action (click / navigate / download / extract) that goes through the normal checks.
     * Returns null when nothing usable came back.
     */
    private suspend fun runSandboxHelper(
        task: WebAgentTask, hands: WebHands, brain: WebBrain, history: List<String>, state: DistilledPageState, log: (String) -> Unit,
    ): AgentAction? {
        val script = withTimeoutOrNull(HELPER_TIMEOUT_MS) { brain.proposeScript(task, state, history) }
        if (script == null) { log("[JarvisWebAgent] Sandbox | the Brain gave no usable helper script"); return null }
        val problem = JsSandbox.validate(script)
        if (problem != null) { log("[JarvisWebAgent] Sandbox | script rejected before running: $problem"); return null }
        log("[JarvisWebAgent] Sandbox | running helper script (${script.length} chars, ${JsSandbox.TIMEOUT_MS / 1000}s timeout)")
        val finding = hands.runSandboxedHelper(script)
        log("[JarvisWebAgent] Sandbox | result: ${finding.describe()}")
        return when (finding) {
            is JsFinding.Element -> AgentAction(ActionType.CLICK, targetId = JsSandbox.TAG_ID, reason = "sandbox helper located ${finding.selector.take(60)}")
            is JsFinding.Link -> AgentAction(if (WebAgentUrls.isFileUrl(finding.url)) ActionType.DOWNLOAD_URL else ActionType.NAVIGATE,
                url = finding.url, reason = "sandbox helper found a link")
            is JsFinding.Data ->
                if (task.targetType == TargetType.FILE || task.targetType == TargetType.IMAGE) null
                else AgentAction(ActionType.EXTRACT_DATA, extractedValue = finding.text, reason = "sandbox helper found the data")
            is JsFinding.None -> null
        }
    }

    private sealed class VisualOutcome {
        class Moved(val state: DistilledPageState, val label: String) : VisualOutcome()
        class Extract(val action: AgentAction) : VisualOutcome()
        object NoResult : VisualOutcome()
    }

    /**
     * Phase 4 · Visual Eye. One low-res screenshot goes to Gemini Vision; the answer is one tap (performed here, then the
     * page is distilled again) or one text (checked like any extraction). The bitmap is already recycled by the hands.
     */
    private suspend fun runVisualEye(task: WebAgentTask, hands: WebHands, brain: WebBrain, state: DistilledPageState, log: (String) -> Unit): VisualOutcome {
        val frame = hands.captureVisualFrame()
        if (frame == null) { log("[JarvisWebAgent] VisualEye | could not take a screenshot (blank or unsupported)"); return VisualOutcome.NoResult }
        log("[JarvisWebAgent] VisualEye | screenshot ${frame.width}x${frame.height} sent to Gemini Vision; bitmap recycled")
        val finding = withTimeoutOrNull(HELPER_TIMEOUT_MS) { brain.askVision(task, state, frame) }
        return when (finding) {
            is VisualFinding.Tap -> {
                log("[JarvisWebAgent] VisualEye | tap '${finding.label}' at ${(finding.fx * 100).toInt()}% x ${(finding.fy * 100).toInt()}%")
                VisualOutcome.Moved(hands.tapAtFraction(finding.fx, finding.fy), finding.label.ifBlank { "image button" })
            }
            is VisualFinding.Text ->
                if (task.targetType == TargetType.FILE || task.targetType == TargetType.IMAGE) { log("[JarvisWebAgent] VisualEye | read text but the task wants a file; ignored"); VisualOutcome.NoResult }
                else { log("[JarvisWebAgent] VisualEye | read ${finding.text.length} chars of text"); VisualOutcome.Extract(AgentAction(ActionType.EXTRACT_DATA, extractedValue = finding.text, reason = "visual eye read the text")) }
            is VisualFinding.None -> { log("[JarvisWebAgent] VisualEye | nothing usable (${finding.reason})"); VisualOutcome.NoResult }
            null -> { log("[JarvisWebAgent] VisualEye | Gemini Vision gave no answer"); VisualOutcome.NoResult }
        }
    }

    private sealed class Settled {
        class Final(val result: WebAgentResult) : Settled()
        class Rejected(val reason: String) : Settled()
    }

    /**
     * An APK is never downloaded before the user says yes: the engine stops at the HEAD check and reports name, size
     * and URL here, and the run ends asking the user. Nothing is written to disk and nothing is installed.
     */
    private fun apkAsk(dl: DownloadOutcome, log: (String) -> Unit): WebAgentResult? {
        if (!dl.needsApkConfirmation) return null
        val name = dl.fileName ?: "app.apk"
        log("[JarvisWebAgent] APK gate | BEFORE download | $name | ${WebMissionVerifier.sizeText(dl.sizeBytes)} | ${dl.url} | waiting for user confirmation")
        return WebAgentResult.NeedsApkConfirmation(name, dl.sizeBytes, dl.url)
    }

    /**
     * Turns a finished download into the run's outcome. Without a verifier it behaves as before; with one, the file
     * must pass [WebMissionVerifier.verifyDownload] first (a rejected junk file is deleted and the run continues).
     */
    private fun settleDownload(dl: DownloadOutcome, finalUrl: String, okNote: String, verifier: WebMissionVerifier?, log: (String) -> Unit): Settled {
        if (verifier == null) {
            val note = if (dl.completed) okNote else "File download started (${dl.error})."
            return Settled.Final(WebAgentResult.Success(note, dl.path, finalUrl))
        }
        val v = verifier.verifyDownload(dl)
        log("[JarvisWebAgent] Verify | file=${dl.path} ok=${v.ok} | ${v.reason}")
        if (!v.ok) {
            if (v.discard) { verifier.discard(dl.path); log("[JarvisWebAgent] Verify | rejected file deleted: ${dl.path}") }
            return Settled.Rejected(v.reason)
        }
        if (dl.duplicate) log("[JarvisWebAgent] Duplicate skip | already saved, not downloaded again: ${dl.path}")
        verifier.remember(dl, v)
        val note = if (dl.duplicate) "This file was already downloaded earlier, so it was not downloaded again." else okNote
        return Settled.Final(WebAgentResult.Success(note, dl.path, finalUrl, duplicate = dl.duplicate))
    }

    /** Page text without any Gemini call. Null when the task type needs the Brain or the page has no text. */
    private suspend fun noAiFallback(task: WebAgentTask, hands: WebHands, why: String, log: (String) -> Unit): WebAgentResult? {
        if (task.targetType != TargetType.DATA && task.targetType != TargetType.AUTO) return null
        val text = try { hands.fullVisibleText()?.takeIf { it.isNotBlank() } } catch (_: Exception) { null } ?: return null
        log("[JarvisWebAgent] No-AI fallback | Gemini unavailable (${why.take(120)}); returning the page text directly")
        val note = "Gemini ka quota/cooldown chal raha hai, isliye ye page ka seedha text hai (bina AI analysis ke):\n\n$text"
        return WebAgentResult.Success(note, text, task.startUrl)
    }

    /** Full-detail policy: for DATA / AUTO answers the complete visible page text is returned together with the Brain's answer. */
    private suspend fun withFullText(extracted: String?, task: WebAgentTask, hands: WebHands): String? {
        if (task.targetType != TargetType.DATA && task.targetType != TargetType.AUTO) return extracted
        val full = hands.fullVisibleText()?.takeIf { it.isNotBlank() } ?: return extracted
        return if (extracted.isNullOrBlank()) full else "$extracted\n\n--- Full page text ---\n$full"
    }
}
