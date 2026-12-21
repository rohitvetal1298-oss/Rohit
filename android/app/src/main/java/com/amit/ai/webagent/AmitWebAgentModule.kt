package com.amit.ai.webagent

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * JavaScript bridge for the Autonomous Web Agent. JS owns the Gemini keys (Settings + rotation), so it passes
 * them in on every call; nothing is stored natively. `runTask` resolves with the result as a JSON string:
 * {"status":"success|needs_user_input|failure", ...} (see [WebAgentResult.toJson]).
 */
class AmitWebAgentModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    override fun getName() = "AmitWebAgent"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    init {
        // Lets JS speak "Sir, verification aa gaya hai, tap karke complete karein" when a CAPTCHA / login pauses the task.
        HumanHandoff.listener = { reason, url ->
            try {
                if (ctx.hasActiveReactInstance()) ctx.getJSModule(com.facebook.react.modules.core.DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("AmitWebAgentHandoff", JSONObject().put("reason", reason).put("url", url).put("voice", HandoffPolicy.VOICE_LINE).toString())
            } catch (_: Throwable) {}
        }
    }

    override fun invalidate() { HumanHandoff.listener = null; super.invalidate() }

    /** Saved website logins. The password goes in here once (from the Settings screen) and never comes back out. Resolves the saved host. */
    @ReactMethod
    fun saveLogin(site: String, username: String, password: String, promise: Promise) {
        try { promise.resolve(AutonomousWebAgent.vault(ctx.applicationContext).save(site, username, password)) }
        catch (e: IllegalArgumentException) { promise.reject("invalid", e.message, e) }
        catch (e: Throwable) { promise.reject("webagent", "Could not save the login: ${e.message}", e) }
    }

    @ReactMethod
    fun removeLogin(site: String, promise: Promise) {
        try { promise.resolve(AutonomousWebAgent.vault(ctx.applicationContext).remove(site)) } catch (e: Throwable) { promise.reject("webagent", e.message, e) }
    }

    /** JSON array string [{host, username, updatedAt}] - never the passwords. */
    @ReactMethod
    fun listLogins(promise: Promise) {
        try {
            val arr = JSONArray()
            AutonomousWebAgent.vault(ctx.applicationContext).list().forEach { arr.put(it.toJson()) }
            promise.resolve(arr.toString())
        } catch (e: Throwable) { promise.reject("webagent", e.message, e) }
    }

    /** Mission log (last 30 tasks, newest first, the running one included) as a JSON array string. */
    @ReactMethod
    fun getMissions(promise: Promise) {
        try { promise.resolve(AutonomousWebAgent.missionLog(ctx.applicationContext).listJson()) } catch (e: Exception) { promise.reject("webagent", e.message, e) }
    }

    /** Nightly, silent deduplication of persisted mission history; no active mission is touched. */
    @ReactMethod
    fun consolidateMissions(promise: Promise) {
        try { promise.resolve(AutonomousWebAgent.missionLog(ctx.applicationContext).consolidate()) }
        catch (e: Exception) { promise.reject("webagent", e.message, e) }
    }

    @ReactMethod
    fun clearMissions(promise: Promise) {
        try { AutonomousWebAgent.missionLog(ctx.applicationContext).clear(); promise.resolve(true) } catch (e: Exception) { promise.reject("webagent", e.message, e) }
    }

    /**
     * [models] = the editable free-tier model ladder from JS Settings (top first; empty = [model] only).
     * [cooldownsJson] = JS's saved (key, model) cooldowns: {"model":[remainingMsForKey0, remainingMsForKey1, ...]}.
     * The result JSON carries back "cooldowns": [{keyIndex, model, status, ms}] for JS to save.
     */
    @ReactMethod
    fun runTask(startUrl: String, goal: String, targetType: String, maxSteps: Int, keys: ReadableArray, model: String,
                models: ReadableArray, cooldownsJson: String, promise: Promise) {
        val keyList = (0 until keys.size()).mapNotNull { keys.getString(it) }.filter { it.isNotBlank() }
        val ladder = (0 until models.size()).mapNotNull { models.getString(it) }
        val seed = parseSeed(cooldownsJson)
        val task = WebAgentTask(startUrl, goal, TargetType.parse(targetType), maxSteps.coerceIn(1, WebAgentRunner.HARD_MAX_STEPS))
        val deferred = AutonomousWebAgent.runAsync(ctx.applicationContext, task, keyList, model.ifBlank { WebAgentBrain.DEFAULT_MODEL }, ladder, seed)
        settle(deferred, promise, withCooldowns = true)
    }

    /** Called only after the user said yes to the APK confirmation (file name, exact size, source URL). Saves it; never installs. */
    @ReactMethod
    fun downloadApprovedApk(url: String, referer: String, promise: Promise) {
        val deferred = AutonomousWebAgent.downloadApprovedApkAsync(ctx.applicationContext, url, referer.ifBlank { null })
        settle(deferred, promise, withCooldowns = false)
    }

    private fun settle(deferred: kotlinx.coroutines.Deferred<WebAgentResult>, promise: Promise, withCooldowns: Boolean) {
        scope.launch {      // wait off the React thread; the promise settles exactly once
            try {
                val json = deferred.await().toJson()
                if (withCooldowns) {
                    val arr = JSONArray()
                    AutonomousWebAgent.takeCooldownEvents().forEach {
                        arr.put(JSONObject().put("keyIndex", it.keyIndex).put("model", it.model).put("status", it.status).put("ms", it.ms))
                    }
                    json.put("cooldowns", arr)
                    val calls = JSONArray()
                    AutonomousWebAgent.takeCallEvents().forEach { calls.put(JSONObject().put("model", it.model).put("ok", it.ok).put("ms", it.ms)) }
                    json.put("calls", calls)
                }
                promise.resolve(json.toString())
            } catch (e: CancellationException) {
                promise.resolve(WebAgentResult.Failure("Cancelled").toJson().toString())
            } catch (e: Exception) {
                promise.reject("webagent", e.message, e)
            }
        }
    }

    private fun parseSeed(json: String): Map<String, List<Long>> = try {
        val o = JSONObject(json.ifBlank { "{}" })
        val names = o.names() ?: JSONArray()
        (0 until names.length()).map { names.optString(it) }
            .associateWith { m -> o.getJSONArray(m).let { a -> (0 until a.length()).map { a.optLong(it) } } }
    } catch (_: Exception) { emptyMap() }

    @ReactMethod
    fun cancel(promise: Promise) { AutonomousWebAgent.cancel(); promise.resolve(true) }

    @ReactMethod
    fun isRunning(promise: Promise) { promise.resolve(AutonomousWebAgent.isRunning) }
    /**
     * Sovereign mission rollback: deletes a TEMPORARY download that a failed / cancelled mission left behind.
     * Only files inside this app's own download / files / cache folders can be removed; anything else resolves false.
     */
    @ReactMethod
    fun deleteTempFile(path: String, promise: Promise) {
        try {
            val f = java.io.File(path).canonicalFile
            val roots = listOfNotNull(ctx.getExternalFilesDir(null), ctx.filesDir, ctx.cacheDir).map { it.canonicalPath + java.io.File.separator }
            val inside = roots.any { f.path.startsWith(it) }
            promise.resolve(inside && f.isFile && f.delete())
        } catch (_: Throwable) { promise.resolve(false) }
    }

    /**
     * Sovereign Module 5: size + SHA-256 + "is this a real .pdf/.apk or an HTML page in disguise" for one file.
     * Resolves a JSON string {exists, ok, reason, sha256, sizeBytes, name, isApk}. [withHash]=false is a cheap existence check.
     * Read-only; the file is streamed, never loaded into memory.
     */
    @ReactMethod
    fun inspectFile(path: String, withHash: Boolean, promise: Promise) {
        scope.launch {
            try { promise.resolve(FileInspector.inspect(path, withHash).toString()) }
            catch (e: Throwable) { promise.reject("webagent", e.message, e) }
        }
    }
}
