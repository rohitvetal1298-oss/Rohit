package com.amit.ai.webagent

import java.util.Locale

/**
 * Cooldowns per (key, model) pair. A key is identified by its index in the list the app's JavaScript settings passed in
 * (the same order JS used to build the snapshot), so no key text is ever stored or logged here.
 * JS owns the persistent state: it seeds this object from its saved cooldowns and takes [events] back afterwards.
 */
class PairCooldowns(private val now: () -> Long = { System.currentTimeMillis() }) {
    data class Event(val keyIndex: Int, val model: String, val status: Int, val ms: Long)

    private val until = HashMap<Pair<Int, String>, Long>()
    private val _events = ArrayList<Event>()
    /** Every cooldown this task set, for JS to save (and for the mission log later). */
    val events: List<Event> get() = _events.toList()

    /** Sovereign Module 3: one finished Gemini call (model, worked or not, milliseconds) for JS adaptive routing (learning.ts). */
    data class Call(val model: String, val ok: Boolean, val ms: Long)
    private val _calls = ArrayList<Call>()
    val calls: List<Call> get() = _calls.toList()
    /** Bounded (40) so a long task cannot grow this list. Only success and rate-limit / busy failures count against a model. */
    fun recordCall(model: String, ok: Boolean, ms: Long) { if (_calls.size < 40) _calls += Call(model, ok, if (ok) ms else 0L) }

    /** [remainingMsByKey] = milliseconds each key (by index) still has to wait on [model]; 0 = ready. */
    fun seed(model: String, remainingMsByKey: List<Long>) {
        remainingMsByKey.forEachIndexed { i, ms -> if (ms > 0) until[i to model] = now() + ms }
    }

    fun remainingMs(keyIndex: Int, model: String): Long = maxOf(0L, (until[keyIndex to model] ?: 0L) - now())
    fun isCooling(keyIndex: Int, model: String): Boolean = remainingMs(keyIndex, model) > 0

    fun put(keyIndex: Int, model: String, status: Int, ms: Long) {
        until[keyIndex to model] = now() + ms
        _events += Event(keyIndex, model, status, ms)
    }

    /** Shortest wait until any (key, model) pair is usable again; 0 when one is ready now. */
    fun soonestReadyMs(keyCount: Int, models: List<String>): Long {
        var best = Long.MAX_VALUE
        for (m in models) for (k in 0 until keyCount) best = minOf(best, remainingMs(k, m))
        return if (best == Long.MAX_VALUE) 0L else best
    }
}

/** What one HTTP attempt produced. */
sealed class GeminiReply {
    data class Ok(val text: String) : GeminiReply()
    data class Http(val status: Int, val body: String) : GeminiReply()
    data class Net(val message: String) : GeminiReply()
}

/**
 * The editable free-tier model ladder (top = tried first) with per-(key, model) cooldowns.
 *  - 429: that (key, model) rests 45 s and the next healthy key is tried at once on the SAME model.
 *  - 503: that (key, model) rests 20 s; when two keys already got 503 on a model, the ladder moves on to the next model.
 *  - 401 / invalid-key message: that key rests 1 h on every model (the key is the problem, not the model).
 *  - other 403: only that (key, model) rests 10 min and the ladder moves on (permission / region / model access).
 *  - 404 on a model (retired / renamed): that model rests 10 min on every key and the ladder moves on.
 * Pure Kotlin (the HTTP call is passed in), so it is unit-tested on the JVM. The JavaScript side owns the model list
 * (Settings) and the saved cooldowns; this class only executes the ladder for one task.
 */
class GeminiLadder(
    private val keyCount: Int,
    private val models: List<String>,
    val cooldowns: PairCooldowns = PairCooldowns(),
    private val log: (String) -> Unit = {},
) {
    private var cursor = 0

    suspend fun call(send: suspend (keyIndex: Int, model: String) -> GeminiReply): String {
        var lastStatus = 0
        var lastMsg = "no attempt"
        for ((mi, model) in models.withIndex()) {
            var busyKeys = 0
            for (i in 0 until keyCount) {
                val k = (cursor + i) % keyCount
                if (cooldowns.isCooling(k, model)) continue
                val startedAt = System.currentTimeMillis()
                when (val r = send(k, model)) {
                    is GeminiReply.Ok -> {
                        cooldowns.recordCall(model, true, System.currentTimeMillis() - startedAt)
                        if (mi > 0 || k != cursor) log("[JarvisWebAgent] Key/model in use | key#$k model=$model")
                        cursor = k
                        return r.text
                    }
                    is GeminiReply.Net -> {
                        lastMsg = r.message
                        log("[JarvisWebAgent] Network error | key#$k model=$model | ${r.message}")
                    }
                    is GeminiReply.Http -> {
                        lastStatus = r.status
                        lastMsg = r.body.take(200)
                        if (r.status == 429 || r.status == 503 || r.status >= 500) cooldowns.recordCall(model, false, 0L)
                        val keyBad = r.status == 401 || Regex("API_KEY_INVALID|API key not valid|API key expired|reported as leaked", RegexOption.IGNORE_CASE).containsMatchIn(r.body)
                        when {
                            r.status == 429 -> {
                                val rest = rest429Ms(r.body)
                                cooldowns.put(k, model, 429, rest)
                                log("[JarvisWebAgent] Key/model switch | key#$k model=$model HTTP 429 -> cooldown ${rest / 1000}s, next key on the same model")
                            }
                            r.status == 503 -> {
                                cooldowns.put(k, model, 503, COOLDOWN_503_MS)
                                busyKeys++
                                log("[JarvisWebAgent] Key/model switch | key#$k model=$model HTTP 503 -> cooldown 20s ($busyKeys busy key(s) on this model)")
                                if (busyKeys >= 2) {
                                    log("[JarvisWebAgent] Model switch | $model is busy on $busyKeys keys -> next model in the ladder")
                                    break
                                }
                            }
                            keyBad -> {
                                for (m in models) cooldowns.put(k, m, r.status, COOLDOWN_BAD_KEY_MS)
                                log("[JarvisWebAgent] Key rejected | key#$k HTTP ${r.status} -> rested 1h on every model")
                            }
                            r.status == 403 -> {
                                // permission / region / model access: only this pair is blamed, the key stays usable on other models
                                cooldowns.put(k, model, 403, COOLDOWN_DENIED_MS)
                                log("[JarvisWebAgent] Model switch | key#$k model=$model HTTP 403 -> rested 10 min, next model")
                                break
                            }
                            r.status == 404 -> {
                                for (kk in 0 until keyCount) cooldowns.put(kk, model, 404, COOLDOWN_MISSING_MODEL_MS)
                                log("[JarvisWebAgent] Model switch | $model not found (HTTP 404) -> rested 10 min, next model")
                                break
                            }
                            r.status >= 500 || r.status == 408 -> log("[JarvisWebAgent] Gemini HTTP ${r.status} | key#$k model=$model | trying next key")
                            else -> throw BrainException("Gemini request rejected (HTTP ${r.status}): $lastMsg", r.status)
                        }
                    }
                }
            }
        }
        val wait = cooldowns.soonestReadyMs(keyCount, models)
        val why = if (wait > 0) "every key/model is cooling down; the next is ready in ${(wait + 999) / 1000}s" else "last HTTP $lastStatus: $lastMsg"
        throw BrainException("All Gemini keys/models failed ($why)", lastStatus)
    }

    companion object {
        const val COOLDOWN_429_MS = 45_000L
        /** A free-tier PER-DAY limit does not recover in 45 s; resting it for a while stops the retry loop that burns the quota. */
        const val COOLDOWN_DAILY_MS = 30 * 60_000L
        const val MAX_HINT_MS = 60 * 60_000L

        /** Google's wait hint: "Please retry in 1h2m3.4s" or the JSON field "retryDelay": "34s". Null when there is none. */
        fun retryHintMs(body: String): Long? {
            val text = Regex("retry in ((?:\\d+h)?(?:\\d+m)?(?:[\\d.]+s)?)", RegexOption.IGNORE_CASE).find(body)?.groupValues?.get(1)?.takeIf { it.isNotBlank() }
                ?: Regex("\"retryDelay\"\\s*:\\s*\"([^\"]+)\"").find(body)?.groupValues?.get(1)
                ?: return null
            val h = Regex("(\\d+)h").find(text)?.groupValues?.get(1)?.toLong() ?: 0L
            val m = Regex("(\\d+)m").find(text)?.groupValues?.get(1)?.toLong() ?: 0L
            val sec = Regex("([\\d.]+)s").find(text)?.groupValues?.get(1)?.toDoubleOrNull() ?: 0.0
            val ms = h * 3_600_000L + m * 60_000L + Math.ceil(sec * 1000).toLong()
            return if (ms > 0) ms else null
        }

        /** How long a (key, model) pair rests after HTTP 429: Google's hint (5 s .. 1 h), else 30 min for a per-day limit, else 45 s. */
        fun rest429Ms(body: String): Long {
            val hint = retryHintMs(body)
            return when {
                hint != null -> hint.coerceIn(5_000L, MAX_HINT_MS)
                body.contains("PerDay", ignoreCase = true) || body.contains("per day", ignoreCase = true) -> COOLDOWN_DAILY_MS
                else -> COOLDOWN_429_MS
            }
        }
        const val COOLDOWN_503_MS = 20_000L
        const val COOLDOWN_BAD_KEY_MS = 60 * 60_000L
        const val COOLDOWN_DENIED_MS = 10 * 60_000L
        const val COOLDOWN_MISSING_MODEL_MS = 10 * 60_000L

        /** "gemini-2.5-flash\nmodels/gemini-2.0-flash, junk!" -> ordered, de-duplicated, valid model names. */
        fun parseModels(raw: List<String>): List<String> =
            raw.map { it.trim().removePrefix("models/") }
                .filter { it.isNotEmpty() && Regex("^[A-Za-z0-9._-]+$").matches(it) }
                .map { it.lowercase(Locale.ROOT) }
                .distinct()
    }
}
