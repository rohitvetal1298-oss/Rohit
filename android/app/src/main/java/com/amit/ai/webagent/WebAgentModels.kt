package com.amit.ai.webagent

import org.json.JSONArray
import org.json.JSONObject

/**
 * Data models for the Autonomous Background Web Agent.
 *
 * The project has no kotlinx.serialization plugin (everything else uses org.json), so these are plain
 * data classes with explicit toJson / fromJson helpers instead of @Serializable. No new build plugin needed.
 */

enum class TargetType { KEY, FILE, DATA, IMAGE, AUTO;
    companion object {
        fun parse(s: String?): TargetType =
            values().firstOrNull { it.name.equals(s?.trim(), ignoreCase = true) } ?: AUTO
    }
}

data class WebAgentTask(
    val startUrl: String,
    val userGoal: String,
    val targetType: TargetType = TargetType.AUTO,
    val maxSteps: Int = 20,
)

data class WebElement(
    val id: Int,
    val tag: String,
    val text: String,
    val href: String?,
    val selectorHint: String,
    /** For input / textarea / select: the field type (text, search, email, select, ...). Null for links and buttons. */
    val inputType: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("tag", tag).put("text", text)
        .put("href", href ?: JSONObject.NULL).put("selectorHint", selectorHint)
        .also { if (inputType != null) it.put("inputType", inputType) }

    companion object {
        fun fromJson(o: JSONObject) = WebElement(
            id = o.optInt("id"),
            tag = o.optString("tag"),
            text = o.optString("text"),
            href = o.optString("href", "").ifEmpty { null },
            selectorHint = o.optString("selectorHint"),
            inputType = o.optString("inputType", "").ifEmpty { null },
        )
    }
}

data class DistilledPageState(
    val url: String,
    val title: String,
    val visibleTextSummary: String,
    val interactiveElements: List<WebElement>,
    val mediaLinks: List<String>,
    val activeTimersDetected: Boolean,
    val possibleCaptcha: Boolean,
    /** Phase 4: the page shows a canvas / image / svg (so a button may be drawn instead of being HTML). Not sent to the Brain. */
    val visualHint: Boolean = false,
    /** Saved logins: a password field (or a lone username / e-mail field of a sign-in page) is visible. Not sent to the Brain. */
    val loginFormVisible: Boolean = false,
    /** Saved logins: the user saved a login for this exact https website. Set by the loop, sent to the Brain as a boolean only. */
    val savedLoginAvailable: Boolean = false,
    /** Where the view is on the page, e.g. "0% - more below" / "100% - end of page". Lets the Brain know when to SCROLL. */
    val scroll: String = "",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("url", url).put("title", title)
        .put("visibleTextSummary", visibleTextSummary)
        .put("interactiveElements", JSONArray().also { a -> interactiveElements.forEach { a.put(it.toJson()) } })
        .put("mediaLinks", JSONArray(mediaLinks))
        .put("activeTimersDetected", activeTimersDetected)
        .put("possibleCaptcha", possibleCaptcha)
        .also { if (savedLoginAvailable) it.put("savedLoginAvailable", true) }
        .also { if (scroll.isNotEmpty()) it.put("scroll", scroll) }

    companion object {
        /** Parses the JSON produced by the DOM distiller script (any missing field falls back to empty/false). */
        fun fromJson(o: JSONObject): DistilledPageState {
            val els = o.optJSONArray("interactiveElements") ?: JSONArray()
            val media = o.optJSONArray("mediaLinks") ?: JSONArray()
            return DistilledPageState(
                url = o.optString("url"),
                title = o.optString("title"),
                visibleTextSummary = o.optString("visibleTextSummary"),
                interactiveElements = (0 until els.length()).mapNotNull { els.optJSONObject(it)?.let(WebElement::fromJson) },
                mediaLinks = (0 until media.length()).map { media.optString(it) }.filter { it.isNotEmpty() },
                activeTimersDetected = o.optBoolean("activeTimersDetected"),
                possibleCaptcha = o.optBoolean("possibleCaptcha"),
                visualHint = o.optBoolean("visualHint"),
                loginFormVisible = o.optBoolean("loginFormVisible"),
                savedLoginAvailable = o.optBoolean("savedLoginAvailable"),
                scroll = o.optString("scroll", ""),
            )
        }
    }
}

enum class ActionType {
    CLICK, NAVIGATE, WAIT, EXTRACT_DATA, DOWNLOAD_URL, DONE, ASK_USER,
    /** Type into a search box / form field (never a password field), optionally submitting. */
    TYPE,
    /** Scroll down one screen (lazy-loaded lists, text further down the page). */
    SCROLL,
    /** Go back one page in the WebView history (wrong path). */
    BACK,
    /** Created by the loop itself when a login form is visible and the user saved a login for this site. The Brain cannot choose it. */
    LOGIN;
    companion object { /** The actions Gemini may answer with (its response schema). */ val BRAIN_CHOICES: List<ActionType> = values().filter { it != LOGIN } }
}

data class AgentAction(
    val action: ActionType,
    val targetId: Int? = null,
    val url: String? = null,
    val waitSeconds: Int? = null,
    val extractedValue: String? = null,
    val reason: String = "",
    /** TYPE: the text to type (or the option to select). */
    val text: String? = null,
    /** TYPE: press Enter / submit the form after typing. */
    val submit: Boolean = false,
    /** The Brain's own short progress notes; sent back to it on the next step so a long task keeps its plan. */
    val memo: String? = null,
) {
    /** Short form for logs and the rolling history, e.g. `CLICK(3)`, `WAIT(12s)`, `NAVIGATE(https://…)`. */
    fun describe(): String = when (action) {
        ActionType.CLICK -> "CLICK($targetId)"
        ActionType.NAVIGATE -> "NAVIGATE($url)"
        ActionType.WAIT -> "WAIT(${waitSeconds ?: 0}s)"
        ActionType.DOWNLOAD_URL -> "DOWNLOAD_URL($url)"
        ActionType.EXTRACT_DATA -> "EXTRACT_DATA"
        ActionType.TYPE -> "TYPE($targetId, \"${(text ?: "").take(30)}\"${if (submit) ", submit" else ""})"
        else -> action.name
    }

    fun toJson(): JSONObject = JSONObject().put("action", action.name)
        .put("targetId", targetId ?: JSONObject.NULL).put("url", url ?: JSONObject.NULL)
        .put("waitSeconds", waitSeconds ?: JSONObject.NULL)
        .put("extractedValue", extractedValue ?: JSONObject.NULL).put("reason", reason)
        .put("text", text ?: JSONObject.NULL).put("submit", submit).put("memo", memo ?: JSONObject.NULL)

    companion object {
        const val MAX_MEMO = 800
        /**
         * Parses Gemini's reply. Tolerates a ```json fence or stray text around the object.
         * Returns null when there is no JSON object or the action name is unknown, so the caller can retry.
         */
        fun fromJson(raw: String): AgentAction? {
            val start = raw.indexOf('{'); val end = raw.lastIndexOf('}')
            if (start < 0 || end <= start) return null
            val o = try { JSONObject(raw.substring(start, end + 1)) } catch (_: Exception) { return null }
            val type = ActionType.values().firstOrNull { it.name.equals(o.optString("action").trim(), ignoreCase = true) }
                ?: return null
            fun str(k: String) = if (o.isNull(k)) null else o.optString(k).ifEmpty { null }
            fun int(k: String) = if (o.isNull(k) || !o.has(k)) null else o.optInt(k)
            return AgentAction(type, int("targetId"), str("url"), int("waitSeconds"), str("extractedValue"), o.optString("reason"),
                text = str("text"), submit = o.optBoolean("submit", false), memo = str("memo")?.take(MAX_MEMO))
        }
    }
}

sealed class WebAgentResult {
    data class Success(val summary: String, val dataOrPath: String?, val finalUrl: String, val duplicate: Boolean = false) : WebAgentResult()
    data class NeedsUserInput(val reason: String, val currentUrl: String) : WebAgentResult()
    /**
     * An .apk was found but NOT downloaded yet: the user must confirm first (file name, exact size, source URL).
     * [sizeBytes] is -1 when the server did not report a size. After a "yes" the app calls `downloadApprovedApk`.
     */
    data class NeedsApkConfirmation(val fileName: String, val sizeBytes: Long, val sourceUrl: String) : WebAgentResult()
    data class Failure(val error: String) : WebAgentResult()

    /** Compact text for notifications and for the voice `functionResponse`. */
    fun toJson(): JSONObject = when (this) {
        is Success -> JSONObject().put("status", "success").put("summary", summary)
            .put("dataOrPath", dataOrPath ?: JSONObject.NULL).put("finalUrl", finalUrl).put("duplicate", duplicate)
        is NeedsUserInput -> JSONObject().put("status", "needs_user_input").put("reason", reason).put("currentUrl", currentUrl)
        is NeedsApkConfirmation -> JSONObject().put("status", "needs_apk_confirmation").put("fileName", fileName)
            .put("sizeBytes", sizeBytes).put("sizeText", WebMissionVerifier.sizeText(sizeBytes))
            .put("sourceUrl", sourceUrl)
        is Failure -> JSONObject().put("status", "failure").put("error", error)
    }
}

/** What a TYPE / SCROLL / BACK step did: the page afterwards and a short note ("OK", or why it did not work). */
data class StepResult(val state: DistilledPageState, val note: String = "OK")

/** Recognises an APK by file name, MIME type or URL path, so it can be confirmed with the user BEFORE any download starts. */
object ApkGate {
    const val APK_MIME = "application/vnd.android.package-archive"

    fun isApk(fileName: String?, mime: String?, url: String? = null): Boolean {
        if (fileName?.trim()?.endsWith(".apk", ignoreCase = true) == true) return true
        if (mime?.substringBefore(';')?.trim().equals(APK_MIME, ignoreCase = true)) return true
        val path = url?.substringBefore('#')?.substringBefore('?').orEmpty()
        return path.endsWith(".apk", ignoreCase = true)
    }
}
