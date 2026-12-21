package com.amit.ai.webagent

import org.json.JSONArray
import org.json.JSONObject

data class MissionEvent(val ts: Long, val kind: String, val text: String)

/** One web task from start to finish: steps, redirects, (key, model) switches, verification, final result. */
data class MissionRecord(
    val id: String, val startedAt: Long, val startUrl: String, val goal: String, val targetType: String,
    var status: String = "running", var verification: String = "n/a", var finalText: String = "", var finishedAt: Long = 0L,
    val events: MutableList<MissionEvent> = ArrayList(),
) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("startedAt", startedAt).put("finishedAt", finishedAt)
        .put("startUrl", startUrl).put("goal", goal).put("targetType", targetType).put("status", status)
        .put("verification", verification).put("finalText", finalText)
        .put("events", JSONArray().also { a -> events.forEach { a.put(JSONObject().put("ts", it.ts).put("kind", it.kind).put("text", it.text)) } })

    companion object {
        fun fromJson(o: JSONObject): MissionRecord {
            val ev = o.optJSONArray("events") ?: JSONArray()
            return MissionRecord(o.optString("id"), o.optLong("startedAt"), o.optString("startUrl"), o.optString("goal"),
                o.optString("targetType"), o.optString("status", "failure"), o.optString("verification", "n/a"),
                o.optString("finalText"), o.optLong("finishedAt"),
                (0 until ev.length()).mapNotNull { ev.optJSONObject(it) }
                    .map { MissionEvent(it.optLong("ts"), it.optString("kind", "info"), it.optString("text")) }.toMutableList())
        }
    }
}

/** Keeps the newest copy of an exact duplicate log row; near-identical repeats within two minutes collapse. */
internal fun dedupeMissionRecords(records: List<MissionRecord>): List<MissionRecord> {
    val kept = ArrayList<MissionRecord>()
    val ids = HashSet<String>()
    val signatures = HashMap<String, MutableList<Long>>()
    for (record in records.sortedByDescending { it.finishedAt }) {
        if (record.id.isNotBlank() && !ids.add(record.id)) continue
        val signature = listOf(
            record.startUrl.trim().trimEnd('/').lowercase(),
            record.goal.trim().replace(Regex("\\s+"), " ").lowercase(),
            record.status, record.finalText.trim(),
        ).joinToString("|")
        val times = signatures.getOrPut(signature) { ArrayList() }
        if (times.any { kotlin.math.abs(it - record.finishedAt) <= 120_000L }) continue
        times += record.finishedAt
        kept += record
    }
    return kept
}

/**
 * Mission log: every `[JarvisWebAgent]` line of a task is copied here (classified), and the finished mission is saved
 * to one small JSON file (last [maxMissions] tasks, [maxEvents] events each, no page HTML). One task runs at a time.
 */
class MissionLog(private val store: IndexStore, private val maxMissions: Int = 30, private val maxEvents: Int = 300) {
    @Volatile private var active: MissionRecord? = null

    @Synchronized fun begin(task: WebAgentTask, now: Long = System.currentTimeMillis()): MissionRecord {
        val r = MissionRecord("m$now", now, task.startUrl, task.userGoal.take(300), task.targetType.name)
        r.events += MissionEvent(now, "start", "Task started: ${task.userGoal.take(200)} (${task.targetType.name}) at ${task.startUrl}")
        active = r
        return r
    }

    /** Copies one log line into the running mission (no-op when none is running). */
    @Synchronized fun note(line: String, now: Long = System.currentTimeMillis()) {
        val r = active ?: return
        if (r.events.size >= maxEvents) return
        val kind = kindOf(line)
        val text = clean(line)
        if (kind == "verify") r.verification = if (line.contains("ok=true")) "passed" else if (line.contains("ok=false")) "rejected" else r.verification
        r.events += MissionEvent(now, kind, text)
    }

    @Synchronized fun end(result: WebAgentResult, now: Long = System.currentTimeMillis()) {
        val r = active ?: return
        when (result) {
            is WebAgentResult.Success -> { r.status = "success"; r.finalText = listOfNotNull(result.summary, result.dataOrPath).joinToString("\n") }
            is WebAgentResult.NeedsUserInput -> { r.status = "needs_user_input"; r.finalText = result.reason }
            is WebAgentResult.NeedsApkConfirmation -> { r.status = "needs_apk_confirmation"; r.finalText = "${result.fileName} | ${WebMissionVerifier.sizeText(result.sizeBytes)} | ${result.sourceUrl}" }
            is WebAgentResult.Failure -> { r.status = "failure"; r.finalText = result.error }
        }
        finish(r, now)
    }

    @Synchronized fun endCancelled(now: Long = System.currentTimeMillis()) {
        val r = active ?: return
        r.status = "cancelled"; r.finalText = "Stopped before it finished."
        finish(r, now)
    }

    private fun finish(r: MissionRecord, now: Long) {
        r.finishedAt = now
        r.finalText = r.finalText.take(MAX_FINAL)
        r.events += MissionEvent(now, "result", "Finished: ${r.status}")
        active = null
        val all = ArrayList<MissionRecord>(); all += r; all += load()
        save(dedupeMissionRecords(all).take(maxMissions))
    }

    /** Newest first; the running mission (if any) is included with status "running". */
    @Synchronized fun listJson(): String {
        val arr = JSONArray()
        active?.let { arr.put(it.toJson()) }
        load().forEach { arr.put(it.toJson()) }
        return arr.toString()
    }

    @Synchronized fun consolidate(): Int {
        val before = load()
        val after = dedupeMissionRecords(before).take(maxMissions)
        val removed = before.size - after.size
        if (removed > 0) save(after)
        return removed
    }

    @Synchronized fun clear() { save(emptyList()) }

    private fun load(): List<MissionRecord> = try {
        val a = JSONArray(store.load() ?: "[]")
        (0 until a.length()).mapNotNull { a.optJSONObject(it)?.let(MissionRecord::fromJson) }
    } catch (_: Exception) { emptyList() }

    private fun save(list: List<MissionRecord>) { store.save(JSONArray().also { a -> list.forEach { a.put(it.toJson()) } }.toString()) }

    companion object {
        private const val PREFIX = "[JarvisWebAgent] "
        private const val MAX_TEXT = 300
        private const val MAX_FINAL = 4000

        private fun clean(line: String): String = line.removePrefix(PREFIX).trim().take(MAX_TEXT)

        /** step | verify | model | popup | redirect | playbook | apk | duplicate | handoff | result | info */
        fun kindOf(line: String): String {
            val head = line.removePrefix(PREFIX).substringBefore(" | ").trim()
            return when {
                head.startsWith("Step") || head.startsWith("Final") -> "step"
                head.startsWith("Verify") -> "verify"
                head.startsWith("Key/model") || head.startsWith("Model switch") || head.startsWith("Key rejected") || head.startsWith("Network error") || head.startsWith("Gemini HTTP") -> "model"
                head.startsWith("Popup") -> "popup"
                head.startsWith("Redirect") -> "redirect"
                head.startsWith("Playbook") -> "playbook"
                head.startsWith("APK gate") || head.startsWith("approved APK") -> "apk"
                head.startsWith("Duplicate") -> "duplicate"
                head.startsWith("Handoff") -> "handoff"
                head.startsWith("Result") -> "result"
                else -> "info"
            }
        }
    }
}
