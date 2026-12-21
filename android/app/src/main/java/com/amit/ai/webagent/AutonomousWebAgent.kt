package com.amit.ai.webagent

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import java.io.File
import kotlin.coroutines.coroutineContext

/**
 * Entry point of the Autonomous Background Web Agent. One task at a time (a 4 GB phone cannot host two WebViews).
 *
 * Call [run] from a coroutine, or [runAsync] and observe [result]. The offscreen WebView lives only for the
 * duration of the task and is always destroyed afterwards, and the foreground service is stopped.
 * The Gemini keys are passed in by the caller (they live in the app's JavaScript settings).
 */
object AutonomousWebAgent {
    const val TAG = "JarvisWebAgent"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val lock = Any()
    private var active: Deferred<WebAgentResult>? = null

    private val _result = MutableStateFlow<WebAgentResult?>(null)
    /** Last finished result (null while running or before the first task). */
    val result: StateFlow<WebAgentResult?> = _result

    private val _progress = MutableStateFlow("")
    /** Human-readable line, e.g. "Jarvis Web Agent: Step 2/10 — Clicking 'Get link'"; empty when idle. */
    val progress: StateFlow<String> = _progress

    val isRunning: Boolean get() = active?.isActive == true

    @Volatile private var missions: MissionLog? = null
    /** The mission log (last 30 tasks) backed by `webagent_missions.json`. */
    fun missionLog(app: Context): MissionLog = missions ?: synchronized(lock) {
        missions ?: MissionLog(FileIndexStore(File(app.applicationContext.filesDir, "webagent_missions.json"))).also { missions = it }
    }

    @Volatile private var vault: CredentialVault? = null
    /** Website logins the user saved (Keystore-encrypted, `webagent_vault.json` in private storage). */
    fun vault(app: Context): CredentialVault = vault ?: synchronized(lock) {
        vault ?: CredentialVault(FileIndexStore(File(app.applicationContext.filesDir, "webagent_vault.json")), KeystoreSecretBox()).also { v ->
            vault = v
            EphemeralSession.keepHostsProvider = { v.list().map { it.host } }     // saved-login sites stay logged in; everything else is wiped
        }
    }

    @Volatile private var lastCooldownEvents: List<PairCooldowns.Event> = emptyList()
    /** (key, model) cooldowns set by the last task, for the JS side to save. Reading clears them. */
    fun takeCooldownEvents(): List<PairCooldowns.Event> = lastCooldownEvents.also { lastCooldownEvents = emptyList() }

    @Volatile private var lastCalls: List<PairCooldowns.Call> = emptyList()
    /** Sovereign Module 3: per-model latency / outcome of the last task's Gemini calls, for JS adaptive routing. Reading clears them. */
    fun takeCallEvents(): List<PairCooldowns.Call> = lastCalls.also { lastCalls = emptyList() }

    suspend fun run(context: Context, task: WebAgentTask, keys: List<String>, model: String = WebAgentBrain.DEFAULT_MODEL,
                    ladder: List<String> = emptyList(), cooldownSeed: Map<String, List<Long>> = emptyMap()): WebAgentResult {
        val d = runAsync(context, task, keys, model, ladder, cooldownSeed)
        return try {
            d.await()
        } catch (e: CancellationException) {
            if (d.isCancelled && coroutineContext.isActive) WebAgentResult.Failure("Cancelled") else throw e
        }
    }

    fun runAsync(context: Context, task: WebAgentTask, keys: List<String>, model: String = WebAgentBrain.DEFAULT_MODEL,
                 ladder: List<String> = emptyList(), cooldownSeed: Map<String, List<Long>> = emptyMap()): Deferred<WebAgentResult> =
        synchronized(lock) {
            if (active?.isActive == true) {
                return CompletableDeferred(WebAgentResult.Failure("Another web task is already running"))
            }
            _result.value = null
            scope.async { execute(context.applicationContext, task, keys, model, ladder, cooldownSeed) }.also { active = it }
        }

    /**
     * Downloads an APK that the user has ALREADY confirmed (file name, exact size and source URL were shown to them first).
     * It is only saved and verified, never installed.
     */
    fun downloadApprovedApkAsync(context: Context, url: String, referer: String?): Deferred<WebAgentResult> =
        synchronized(lock) {
            if (active?.isActive == true) {
                return CompletableDeferred(WebAgentResult.Failure("Another web task is already running"))
            }
            _result.value = null
            scope.async { executeApprovedApk(context.applicationContext, url, referer) }.also { active = it }
        }

    private suspend fun executeApprovedApk(app: Context, url: String, referer: String?): WebAgentResult {
        vault(app)                                      // installs the "keep saved-login sessions" rule before any wipe
        BackgroundWebAgentService.start(app, "Jarvis Web Agent: downloading the approved APK…")
        val index = DownloadIndex(FileIndexStore(File(app.filesDir, "webagent_downloads.json")))
        val mission = missionLog(app)
        mission.begin(WebAgentTask(url, "Download the user-approved APK", TargetType.FILE))
        val engine = HeadlessWebEngine(app, index) { mission.note(it) }
        val verifier = WebMissionVerifier(index = index)
        try {
            val dl = engine.downloadApproved(url, referer)
            if (dl.path == null) return finish(WebAgentResult.Failure("The APK download failed: ${dl.error ?: "unknown error"}"), mission)
            val v = verifier.verifyDownload(dl)
            val vLine = "[JarvisWebAgent] Verify | approved APK file=${dl.path} ok=${v.ok} | ${v.reason}"
            Log.i(TAG, vLine); mission.note(vLine)
            if (!v.ok) {
                if (v.discard) verifier.discard(dl.path)
                return finish(WebAgentResult.Failure("The downloaded file was rejected: ${v.reason}"), mission)
            }
            verifier.remember(dl, v)
            val note = (if (dl.duplicate) "This APK was already downloaded earlier. " else "APK downloaded and verified. ") +
                "It is saved on the phone and was NOT installed."
            return finish(WebAgentResult.Success(note, dl.path, url, duplicate = dl.duplicate), mission)
        } catch (e: CancellationException) {
            _result.value = WebAgentResult.Failure("Cancelled")
            mission.endCancelled()
            throw e
        } finally {
            engine.wipeSessionOnDestroy = true      // the approved download was the last user of this session's cookies
            engine.destroy()
            BackgroundWebAgentService.stop(app)
        }
    }

    /** Stops the running task (the notification's Stop button calls this). */
    fun cancel() { active?.cancel() }

    private suspend fun execute(app: Context, task: WebAgentTask, keys: List<String>, model: String,
                                ladder: List<String>, cooldownSeed: Map<String, List<Long>>): WebAgentResult {
        vault(app)                                      // installs the "keep saved-login sessions" rule BEFORE the start-of-task wipe
        val cooldowns = PairCooldowns()
        val models = GeminiLadder.parseModels(ladder).ifEmpty { listOf(model) }
        models.forEach { m -> cooldownSeed[m]?.let { cooldowns.seed(m, it) } }
        val mission = missionLog(app)
        val tee: (String) -> Unit = { Log.i(TAG, it); mission.note(it) }
        val brain = try { WebAgentBrain(keys, model, ladderModels = models, cooldowns = cooldowns, log = tee) }
        catch (e: IllegalArgumentException) { return finish(WebAgentResult.Failure("No Gemini API key configured")) }
        mission.begin(task)

        BackgroundWebAgentService.start(app, "Jarvis Web Agent: starting…")
        val index = DownloadIndex(FileIndexStore(java.io.File(app.filesDir, "webagent_downloads.json")))
        val engine = HeadlessWebEngine(app, index, loadImages = task.targetType == TargetType.IMAGE) { mission.note(it) }
        engine.goalWords = DomDistiller.goalWords(task.userGoal)       // links / fields that match the goal are shown to the Brain first
        var outcome: WebAgentResult? = null
        EphemeralSession.beginTask { Log.i(TAG, it) }           // start with no cookies from a previous site (except a CAPTCHA/login resume)
        try {
            val r = WebAgentRunner.run(
                task, engine, brain,
                onProgress = { step, max, msg -> setProgress("Jarvis Web Agent: Step $step/$max — $msg") },
                log = tee,
                verifier = WebMissionVerifier(index = index),
                playbook = DomainPlaybook(FileIndexStore(File(app.filesDir, "webagent_playbook.json"))),
                credentials = vault(app))
            outcome = r
            return finish(r, mission)
        } catch (e: CancellationException) {
            _result.value = WebAgentResult.Failure("Cancelled")
            mission.endCancelled()
            throw e
        } finally {
            EphemeralSession.endTask(outcome)
            engine.wipeSessionOnDestroy = EphemeralSession.shouldWipeAfter(outcome)   // kept only while an APK approval / CAPTCHA login is pending
            engine.destroy()                          // detach + destroy the WebView: no leaked RAM
            lastCooldownEvents = cooldowns.events
            lastCalls = cooldowns.calls
            _progress.value = ""
            BackgroundWebAgentService.stop(app)
        }
    }

    private fun finish(r: WebAgentResult, mission: MissionLog? = null): WebAgentResult {
        mission?.end(r)
        Log.i(TAG, "[JarvisWebAgent] Result | ${r.toJson()}")     // `adb logcat -s JarvisWebAgent` shows every step and this line
        _result.value = r
        return r
    }

    private fun setProgress(text: String) {
        _progress.value = text
        BackgroundWebAgentService.setStatus(text)
    }
}
