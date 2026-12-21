package com.amit.ai.webagent

import android.util.Log
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The "brain": sends one compact page snapshot to Gemini (REST generateContent, JSON mode) and gets back ONE
 * [AgentAction]. It never browses. The app keeps its Gemini keys in JavaScript settings (with rotation), so the
 * caller passes the key list in. Phase 2: the model is chosen from an editable free-tier ladder with cooldowns per
 * (key, model) pair (see [GeminiLadder]); the JS side keeps the list and the saved cooldowns.
 */
class WebAgentBrain(
    private val keys: List<String>,
    private val model: String = DEFAULT_MODEL,
    private val baseUrl: String = "https://generativelanguage.googleapis.com",
    private val http: OkHttpClient = defaultClient(),
    ladderModels: List<String> = emptyList(),
    val cooldowns: PairCooldowns = PairCooldowns(),
    private val log: (String) -> Unit = { Log.i(TAG, it) },
) : WebBrain {
    private val usable: List<String> = keys.filter { it.isNotBlank() }
    private val ladder = GeminiLadder(
        usable.size,
        GeminiLadder.parseModels(ladderModels).ifEmpty { listOf(model.removePrefix("models/")) },
        cooldowns, log)

    /** The Brain's own notes from its previous step (one Brain object = one task), sent back so a long task keeps its plan. */
    @Volatile private var memo: String? = null

    init { require(keys.any { it.isNotBlank() }) { "No Gemini API key available" } }

    /** Decides the next action. Throws [BrainException] when Gemini cannot be reached or keeps replying with invalid actions. */
    override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
        // Rule 1 is enforced here too: never spend a call (or risk a wrong click) on a CAPTCHA page.
        if (state.possibleCaptcha) {
            return AgentAction(ActionType.ASK_USER, reason = "CAPTCHA / human verification detected on ${state.url}")
        }
        var feedback: String? = null
        repeat(MAX_ATTEMPTS) { attempt ->
            val text = callGemini(WebAgentPrompt.userPrompt(task, step, history, state, feedback, memo))
            val action = AgentAction.fromJson(text)
            val problem = if (action == null) "not a valid action JSON object" else WebAgentPrompt.validate(action, task, state, history)
            if (problem == null && action != null) { action.memo?.let { memo = it }; return WebAgentPrompt.normalize(action) }
            Log.w(TAG, "brain reply rejected (attempt ${attempt + 1}): $problem")
            feedback = problem
        }
        throw BrainException("Gemini did not return a usable action after $MAX_ATTEMPTS tries ($feedback)")
    }

    /**
     * Phase 4 last resort: asks for ONE small helper script (validated by [JsSandbox] before it is returned; up to 2 tries).
     * Returns null on any failure: this optional helper must never end the whole task.
     */
    override suspend fun proposeScript(task: WebAgentTask, state: DistilledPageState, history: List<String>): String? {
        if (state.possibleCaptcha) return null
        var feedback: String? = null
        repeat(2) { attempt ->
            val text = try { callGeminiBody(JsHelperPrompt.requestBody(JsHelperPrompt.userPrompt(task, state, history, feedback))) }
            catch (e: BrainException) { log("[JarvisWebAgent] Sandbox | Gemini could not write a helper script: ${e.message}"); return null }
            val script = JsHelperPrompt.extractScript(text)
            val problem = if (script == null) "reply had no \"script\" field" else JsSandbox.validate(script)
            if (problem == null) return script
            log("[JarvisWebAgent] Sandbox | Gemini script rejected (attempt ${attempt + 1}): $problem")
            feedback = problem
        }
        return null
    }

    /** Phase 4 Visual Eye: one screenshot to Gemini Vision (same key + model ladder). Null on any failure; never ends the task. */
    override suspend fun askVision(task: WebAgentTask, state: DistilledPageState, frame: VisualFrame): VisualFinding? {
        if (state.possibleCaptcha) return null
        return try {
            VisualEye.parseFinding(callGeminiBody(VisualEye.requestBody(VisualEye.userPrompt(task, state, frame), frame)), frame)
        } catch (e: BrainException) { log("[JarvisWebAgent] VisualEye | Gemini Vision failed: ${e.message}"); null }
    }

    private suspend fun callGemini(userPrompt: String): String = callGeminiBody(WebAgentPrompt.requestBody(userPrompt))

    private suspend fun callGeminiBody(requestJson: JSONObject): String {
        val body = requestJson.toString().toRequestBody(JSON)
        return ladder.call { keyIndex, modelName ->
            val url = "${baseUrl.trimEnd('/')}/v1beta/models/${modelName.removePrefix("models/")}:generateContent"
            val req = Request.Builder().url(url).header("x-goog-api-key", usable[keyIndex]).post(body).build()   // key in header, never in a logged URL
            try {
                http.newCall(req).await().use { resp ->
                    val text = resp.body?.string().orEmpty()
                    if (resp.isSuccessful) GeminiReply.Ok(WebAgentPrompt.extractText(text)) else GeminiReply.Http(resp.code, text)
                }
            } catch (e: IOException) {
                GeminiReply.Net(e.message ?: e.javaClass.simpleName)
            }
        }
    }

    private suspend fun Call.await(): Response = suspendCancellableCoroutine { c ->
        c.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) { if (c.isActive) c.resumeWithException(e) }
            override fun onResponse(call: Call, response: Response) { if (c.isActive) c.resume(response) else response.close() }
        })
    }

    companion object {
        const val TAG = "JarvisWebAgent"
        /** Fast and cheap; the caller may pass the model the app already uses instead. */
        const val DEFAULT_MODEL = "gemini-3.5-flash"
        private const val MAX_ATTEMPTS = 2   // each retry is another Gemini call; 3 burned the free quota too fast
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private fun defaultClient() = OkHttpClient.Builder()
            .callTimeout(30, TimeUnit.SECONDS).connectTimeout(10, TimeUnit.SECONDS).build()
    }
}
