package com.amit.ai.automation

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Local, bounded memory for UI targets with verified outcomes.
 *
 * Coordinates are hints only and can never authorize an action. A caller must
 * locate a fresh, visible, enabled Accessibility node before every tap.
 *
 * Writes use SharedPreferences.apply(); no disk fsync is performed on the tap
 * path. Reads are bounded to MAX_ENTRIES and do not retain AccessibilityNodes.
 */
object VerifiedVisualMemory {
    private const val PREFS = "amit_verified_visual_memory"
    private const val KEY_ENTRIES = "entries"
    private const val MAX_ENTRIES = 120
    private const val MIN_LOOKUP_CONFIDENCE = 0.85
    private const val INITIAL_CONFIDENCE = 0.85
    private const val MAX_CONFIDENCE = 0.99
    private const val MAX_FAILURES_BEFORE_QUARANTINE = 2

    private val allowedEvidence = setOf(
        "skip_ad_target_gone_and_ad_ui_gone",
        "skip_ad_same_app_transition_verified",
    )

    fun isSkipAdLabel(label: String): Boolean = VerifiedLearningPolicy.isSkipAdLabel(label)

    /**
     * Conservative ad-state check. False means "not enough evidence", not
     * necessarily that an ad is still playing.
     */
    fun hasAdUiMarkers(nodes: List<AccessibilityNodeHelper.UiNode>): Boolean =
        nodes.any { node -> VerifiedLearningPolicy.isAdUiMarkerLabel(node.label) }

    /** Independent ad context; a bare Skip button alone is deliberately insufficient. */
    fun hasAdContextMarkers(nodes: List<AccessibilityNodeHelper.UiNode>): Boolean =
        nodes.any { node -> VerifiedLearningPolicy.isAdContextMarkerLabel(node.label) }

    fun recordVerifiedTap(
        context: Context,
        packageName: String,
        label: String,
        element: JSONObject?,
        screenWidth: Int,
        screenHeight: Int,
        verificationEvidence: String,
    ): Boolean {
        val cleanPackage = packageName.trim()
        val cleanLabel = label.trim().take(80)
        if (cleanPackage.isEmpty() || cleanLabel.isEmpty() ||
            screenWidth <= 0 || screenHeight <= 0 || element == null ||
            element.optBoolean("password", false) ||
            !element.optBoolean("clickable", false) ||
            !element.optBoolean("enabled", false) ||
            verificationEvidence !in allowedEvidence || !isSkipAdLabel(cleanLabel)
        ) return false

        val bounds = element.optJSONObject("bounds") ?: return false
        val left = bounds.optInt("l", -1)
        val top = bounds.optInt("t", -1)
        val right = bounds.optInt("r", -1)
        val bottom = bounds.optInt("b", -1)
        if (left < 0 || top < 0 || right <= left || bottom <= top ||
            right > screenWidth || bottom > screenHeight
        ) return false

        synchronized(this) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val old = readEntries(prefs)
            val next = JSONArray()
            var previous: JSONObject? = null
            for (i in 0 until old.length()) {
                val item = old.optJSONObject(i) ?: continue
                if (sameKey(item, cleanPackage, cleanLabel)) previous = item
                else next.put(item)
            }
            val priorSuccesses = previous?.optInt("success_count", 0) ?: 0
            val confidence = (INITIAL_CONFIDENCE + priorSuccesses * 0.02).coerceAtMost(MAX_CONFIDENCE)
            val entry = JSONObject()
                .put("package", cleanPackage)
                .put("label", cleanLabel)
                .put("normalized_x", ((left + right) / 2.0) / screenWidth)
                .put("normalized_y", ((top + bottom) / 2.0) / screenHeight)
                .put("normalized_left", left.toDouble() / screenWidth)
                .put("normalized_top", top.toDouble() / screenHeight)
                .put("normalized_right", right.toDouble() / screenWidth)
                .put("normalized_bottom", bottom.toDouble() / screenHeight)
                .put("view_id", element.optString("view_id", "").take(160))
                .put("class", element.optString("class", "").take(80))
                .put("screen_width", screenWidth)
                .put("screen_height", screenHeight)
                .put("verified_at", System.currentTimeMillis())
                .put("verification", verificationEvidence)
                .put("status", "verified")
                .put("confidence", confidence)
                .put("success_count", priorSuccesses + 1)
                .put("failure_count", 0)
            next.put(entry)
            writeBounded(prefs, next)
        }
        return true
    }

    /** Failed attempts are diagnostic only and are never returned as tap hints. */
    fun recordFailedTap(context: Context, packageName: String, label: String, reason: String) {
        val pkg = packageName.trim()
        val cleanLabel = label.trim().take(80)
        if (pkg.isEmpty() || cleanLabel.isEmpty() || !isSkipAdLabel(cleanLabel)) return
        synchronized(this) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val old = readEntries(prefs)
            val next = JSONArray()
            var previous: JSONObject? = null
            for (i in 0 until old.length()) {
                val item = old.optJSONObject(i) ?: continue
                if (sameKey(item, pkg, cleanLabel)) previous = item
                else next.put(item)
            }
            val failures = (previous?.optInt("failure_count", 0) ?: 0) + 1
            val priorConfidence = previous?.optDouble("confidence", 0.0) ?: 0.0
            val status = if (failures >= MAX_FAILURES_BEFORE_QUARANTINE) "quarantined"
                else if (previous?.optString("status") == "verified") "needs_reverification"
                else "unverified"
            val entry = (previous?.let { JSONObject(it.toString()) } ?: JSONObject())
                .put("package", pkg)
                .put("label", cleanLabel)
                .put("status", status)
                .put("confidence", (priorConfidence - 0.20).coerceAtLeast(0.0))
                .put("failure_count", failures)
                .put("last_failure", reason.take(120))
                .put("last_failure_at", System.currentTimeMillis())
            next.put(entry)
            writeBounded(prefs, next)
        }
    }

    /** Explicit rollback/quarantine for a known-bad learned pattern. */
    fun invalidate(context: Context, packageName: String, label: String, reason: String): Boolean {
        val pkg = packageName.trim()
        val cleanLabel = label.trim()
        if (pkg.isEmpty() || cleanLabel.isEmpty()) return false
        synchronized(this) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val old = readEntries(prefs)
            val next = JSONArray()
            var found = false
            for (i in 0 until old.length()) {
                val item = old.optJSONObject(i) ?: continue
                if (sameKey(item, pkg, cleanLabel)) {
                    found = true
                    next.put(JSONObject(item.toString())
                        .put("status", "quarantined")
                        .put("confidence", 0.0)
                        .put("last_failure", reason.take(120))
                        .put("invalidated_at", System.currentTimeMillis()))
                } else next.put(item)
            }
            if (found) writeBounded(prefs, next)
            return found
        }
    }

    /** Returns a hint only for verified, high-confidence records. */
    fun lookup(context: Context, packageName: String, label: String): JSONObject? {
        val pkg = packageName.trim()
        val cleanLabel = label.trim()
        if (pkg.isEmpty() || cleanLabel.isEmpty()) return null
        val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val entries = readEntries(prefs)
        for (i in entries.length() - 1 downTo 0) {
            val item = entries.optJSONObject(i) ?: continue
            if (sameKey(item, pkg, cleanLabel) &&
                item.optString("status") == "verified" &&
                item.optDouble("confidence", 0.0) >= MIN_LOOKUP_CONFIDENCE &&
                item.optInt("failure_count", 0) == 0
            ) {
                return JSONObject(item.toString()).put("hint_only", true)
            }
        }
        return null
    }

    /* ------------------------------------------------------------------------------------------
     * Zero-AI fast playbooks (Module 4). Repeated flows are stored as light UI fingerprints
     * (view id, text, class, structure hash, RELATIVE coordinates; never screenshots) and replayed
     * by re-finding each fingerprint on the live accessibility tree, with no Gemini call.
     * Same rules as the skip-ad memory: a fingerprint is a hint, a fresh visible enabled node is
     * always required before a tap. Rules live in UiFingerprintPolicy (pure, JVM-tested).
     * ------------------------------------------------------------------------------------------ */

    private const val PB_PREFS = "amit_ui_playbooks"
    private const val PB_KEY = "flows"

    data class Playbook(
        val flow: String,
        val steps: List<UiFingerprintPolicy.Step>,
        val status: String,
        val runCount: Int,
        val failStreak: Int,
        val healCount: Int,
        val updatedAt: Long,
    )

    private fun fpToJson(f: UiFingerprintPolicy.Fingerprint): JSONObject = JSONObject()
        .put("view_id", f.viewId).put("text", f.text).put("class", f.className).put("screen_hash", f.screenHash)
        .put("rx", f.relX).put("ry", f.relY).put("rw", f.relW).put("rh", f.relH)

    private fun fpFromJson(o: JSONObject): UiFingerprintPolicy.Fingerprint = UiFingerprintPolicy.Fingerprint(
        viewId = o.optString("view_id"), text = o.optString("text"), className = o.optString("class"),
        screenHash = o.optString("screen_hash"),
        relX = o.optDouble("rx", 0.0), relY = o.optDouble("ry", 0.0), relW = o.optDouble("rw", 0.0), relH = o.optDouble("rh", 0.0),
    )

    private fun pbRoot(ctx: Context): JSONObject =
        runCatching { JSONObject(ctx.applicationContext.getSharedPreferences(PB_PREFS, Context.MODE_PRIVATE).getString(PB_KEY, "{}")) }
            .getOrDefault(JSONObject())

    private fun pbWrite(ctx: Context, root: JSONObject) {
        // Bounded: drop the least recently updated flows beyond MAX_FLOWS.
        val names = root.keys().asSequence().toList()
        if (names.size > UiFingerprintPolicy.MAX_FLOWS) {
            names.sortedBy { root.optJSONObject(it)?.optLong("updated_at", 0L) ?: 0L }
                .take(names.size - UiFingerprintPolicy.MAX_FLOWS)
                .forEach { root.remove(it) }
        }
        ctx.applicationContext.getSharedPreferences(PB_PREFS, Context.MODE_PRIVATE).edit().putString(PB_KEY, root.toString()).apply()
    }

    private fun pbFrom(flow: String, o: JSONObject): Playbook {
        val arr = o.optJSONArray("steps") ?: JSONArray()
        val steps = (0 until arr.length()).mapNotNull { i ->
            val s = arr.optJSONObject(i) ?: return@mapNotNull null
            val f = s.optJSONObject("fp") ?: return@mapNotNull null
            UiFingerprintPolicy.Step(s.optString("pkg"), fpFromJson(f))
        }
        return Playbook(
            flow, steps, o.optString("status", "verified"), o.optInt("run_count", 0),
            o.optInt("fail_streak", 0), o.optInt("heal_count", 0), o.optLong("updated_at", 0L),
        )
    }

    /** Store a recorded flow. Replaces any older flow of the same name and clears its failure streak. */
    fun savePlaybook(ctx: Context, flowRaw: String, steps: List<UiFingerprintPolicy.Step>): Boolean {
        val flow = UiFingerprintPolicy.cleanFlowName(flowRaw)
        if (flow.isEmpty() || steps.isEmpty() || steps.size > UiFingerprintPolicy.MAX_STEPS) return false
        if (steps.any { it.packageName.isBlank() }) return false
        synchronized(this) {
            val root = pbRoot(ctx)
            val arr = JSONArray()
            steps.forEach { arr.put(JSONObject().put("pkg", it.packageName).put("fp", fpToJson(it.fp))) }
            root.put(flow, JSONObject().put("steps", arr).put("status", "verified")
                .put("run_count", 0).put("fail_streak", 0).put("heal_count", 0)
                .put("updated_at", System.currentTimeMillis()))
            pbWrite(ctx, root)
        }
        return true
    }

    fun loadPlaybook(ctx: Context, flowRaw: String): Playbook? {
        val flow = UiFingerprintPolicy.cleanFlowName(flowRaw)
        val o = pbRoot(ctx).optJSONObject(flow) ?: return null
        return pbFrom(flow, o)
    }

    fun listPlaybooks(ctx: Context): List<Playbook> {
        val root = pbRoot(ctx)
        return root.keys().asSequence().mapNotNull { k -> root.optJSONObject(k)?.let { pbFrom(k, it) } }
            .sortedByDescending { it.updatedAt }.toList()
    }

    fun deletePlaybook(ctx: Context, flowRaw: String): Boolean = synchronized(this) {
        val flow = UiFingerprintPolicy.cleanFlowName(flowRaw)
        val root = pbRoot(ctx)
        val had = root.remove(flow) != null
        if (had) pbWrite(ctx, root)
        had
    }

    /** Self-heal: replace ONE step's fingerprint after drift was resolved (locally or by a single vision call). */
    fun healPlaybookStep(ctx: Context, flowRaw: String, index: Int, fp: UiFingerprintPolicy.Fingerprint): Boolean {
        val flow = UiFingerprintPolicy.cleanFlowName(flowRaw)
        synchronized(this) {
            val root = pbRoot(ctx)
            val o = root.optJSONObject(flow) ?: return false
            val steps = o.optJSONArray("steps") ?: return false
            val step = steps.optJSONObject(index) ?: return false
            step.put("fp", fpToJson(fp))
            o.put("heal_count", o.optInt("heal_count", 0) + 1).put("updated_at", System.currentTimeMillis())
            pbWrite(ctx, root)
            return true
        }
    }

    /** Count a replay outcome. Returns the flow's status afterwards ("verified" / "quarantined"). */
    fun recordPlaybookRun(ctx: Context, flowRaw: String, ok: Boolean): String {
        val flow = UiFingerprintPolicy.cleanFlowName(flowRaw)
        synchronized(this) {
            val root = pbRoot(ctx)
            val o = root.optJSONObject(flow) ?: return "missing"
            val streak = if (ok) 0 else o.optInt("fail_streak", 0) + 1
            val status = UiFingerprintPolicy.statusAfter(streak)
            o.put("run_count", o.optInt("run_count", 0) + 1).put("fail_streak", streak).put("status", status)
                .put("updated_at", System.currentTimeMillis())
            pbWrite(ctx, root)
            return status
        }
    }

    private fun sameKey(item: JSONObject, pkg: String, label: String): Boolean =
        item.optString("package") == pkg &&
            item.optString("label").lowercase(Locale.ROOT) == label.lowercase(Locale.ROOT)

    private fun readEntries(prefs: android.content.SharedPreferences): JSONArray =
        runCatching { JSONArray(prefs.getString(KEY_ENTRIES, "[]")) }.getOrDefault(JSONArray())

    private fun writeBounded(prefs: android.content.SharedPreferences, entries: JSONArray) {
        val bounded = JSONArray()
        val start = maxOf(0, entries.length() - MAX_ENTRIES)
        for (i in start until entries.length()) bounded.put(entries.getJSONObject(i))
        prefs.edit().putString(KEY_ENTRIES, bounded.toString()).apply()
    }
}
