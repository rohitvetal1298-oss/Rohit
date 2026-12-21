package com.amit.ai.webagent

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.Locale

/** One remembered step: the visible button text + tag (+ selector hint), or a timer wait. Never page HTML. */
data class PlaybookStep(val kind: String, val text: String, val tag: String, val selectorHint: String, val waitSeconds: Int) {
    companion object { const val CLICK = "CLICK"; const val WAIT = "WAIT" }
}

data class Playbook(val steps: List<PlaybookStep>, val hits: Int, val fails: Int, val savedAt: Long)

/**
 * Lightweight per-domain step cache: the winning click/wait sequence is saved in one small JSON file, so a repeat visit
 * to the same site replays it without asking Gemini at every step. Keyed by host + target type. A playbook that fails
 * twice in a row is dropped. No Room, no HTML: only button texts, tags and selector hints.
 */
class DomainPlaybook(
    private val store: IndexStore,
    private val maxDomains: Int = 60,
    private val now: () -> Long = { System.currentTimeMillis() },
) {
    @Synchronized fun get(host: String, target: TargetType): Playbook? =
        if (host.isBlank()) null else readAll()[key(host, target)]?.takeIf { it.steps.isNotEmpty() }

    /** Saves a freshly learned winning sequence (replacing an older one for the same domain). */
    @Synchronized fun save(host: String, target: TargetType, steps: List<PlaybookStep>) {
        if (host.isBlank() || steps.none { it.kind == PlaybookStep.CLICK }) return
        val all = readAll().toMutableMap()
        val clean = steps.takeLast(MAX_STEPS).map { it.copy(text = it.text.take(80), selectorHint = it.selectorHint.take(120)) }
        all.remove(key(host, target))
        all[key(host, target)] = Playbook(clean, 0, 0, now())
        writeAll(all)
    }

    /** After a run that replayed the playbook: success clears the failure streak, two failures in a row delete it. */
    @Synchronized fun markUsed(host: String, target: TargetType, success: Boolean) {
        val all = readAll().toMutableMap()
        val k = key(host, target)
        val p = all[k] ?: return
        if (success) all[k] = p.copy(hits = p.hits + 1, fails = 0)
        else if (p.fails + 1 >= 2) all.remove(k)
        else all[k] = p.copy(fails = p.fails + 1)
        writeAll(all)
    }

    private fun readAll(): Map<String, Playbook> = try {
        val o = JSONObject(store.load() ?: "{}")
        val out = LinkedHashMap<String, Playbook>()
        val names = o.names() ?: JSONArray()
        for (n in 0 until names.length()) {
            val k = names.optString(n)
            val b = o.optJSONObject(k) ?: continue
            val arr = b.optJSONArray("steps") ?: continue
            val steps = (0 until arr.length()).mapNotNull { i ->
                arr.optJSONObject(i)?.let { PlaybookStep(it.optString("k"), it.optString("t"), it.optString("g"), it.optString("h"), it.optInt("w")) }
            }
            out[k] = Playbook(steps, b.optInt("hits"), b.optInt("fails"), b.optLong("at"))
        }
        out
    } catch (_: Exception) { emptyMap() }

    private fun writeAll(all: Map<String, Playbook>) {
        val o = JSONObject()
        all.entries.toList().takeLast(maxDomains).forEach { (k, p) ->
            val arr = JSONArray()
            p.steps.forEach { arr.put(JSONObject().put("k", it.kind).put("t", it.text).put("g", it.tag).put("h", it.selectorHint).put("w", it.waitSeconds)) }
            o.put(k, JSONObject().put("steps", arr).put("hits", p.hits).put("fails", p.fails).put("at", p.savedAt))
        }
        store.save(o.toString())
    }

    companion object {
        const val MAX_STEPS = 8
        fun key(host: String, target: TargetType) = "${host.lowercase(Locale.ROOT)}|${target.name}"

        fun hostOf(url: String): String = try { URI(url.trim()).host?.lowercase(Locale.ROOT)?.removePrefix("www.").orEmpty() } catch (_: Exception) { "" }

        /** Finds the page element a remembered CLICK step means: same tag and same visible text (or same selector hint when it had no text). */
        fun match(step: PlaybookStep, elements: List<WebElement>): WebElement? {
            val t = step.text.trim()
            return if (t.isNotEmpty()) elements.firstOrNull { it.tag.equals(step.tag, true) && it.text.trim().equals(t, true) }
            else elements.firstOrNull { it.tag.equals(step.tag, true) && step.selectorHint.isNotEmpty() && it.selectorHint == step.selectorHint }
        }
    }
}
