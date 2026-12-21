package com.amit.ai

import org.json.JSONObject
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Second opinion on a wake-word hit, so a TV or a noisy room does not open the
 * app. The recogniser only knows "this sounded like Hey Jarvis"; the gate adds
 * three checks that background audio usually fails:
 *
 *  1. Loudness against the room. A steady TV or crowd raises the room's noise
 *     floor; a person who deliberately says the phrase is clearly above it.
 *  2. Word confidence. A phrase the recogniser was unsure of is dropped.
 *  3. The phrase must be the whole utterance (checked by the caller): speech
 *     that merely contains it, as TV dialogue does, is ignored.
 *
 * Pure Kotlin with no Android types, so it is unit-testable.
 */
class WakeGate {
    private var floor = 0.0
    private var peak = 0.0

    /** Call for every audio buffer, in order. */
    fun feed(rms: Double) {
        floor = when {
            floor == 0.0 -> max(rms, MIN_FLOOR)
            // clearly louder than the room = a voice or a bang: barely learn from it,
            // otherwise the phrase itself would raise the bar it has to clear
            rms > floor * 1.5 -> floor * 0.9995 + rms * 0.0005
            else -> floor * 0.98 + rms * 0.02             // ~10 s memory of the room
        }
        floor = max(floor, MIN_FLOOR)
        if (rms > peak) peak = rms
    }

    /** Nothing is being said: forget the loudness of what came before. */
    fun resetPeak(rms: Double) {
        peak = rms
    }

    fun accepts(sensitivity: String, resultJson: String): Boolean {
        val s = Level.of(sensitivity)
        val loudEnough = peak >= ABS_MIN && peak >= floor * s.ratio
        return loudEnough && confidentEnough(resultJson, s.minConf)
    }

    /** Plain-words reason a phrase was refused, for the Settings screen and the log. */
    fun explain(sensitivity: String, resultJson: String): String {
        val s = Level.of(sensitivity)
        if (peak < ABS_MIN) return "too quiet (voice %.0f, needs %.0f)".format(peak, ABS_MIN)
        if (peak < floor * s.ratio) {
            return "not louder than the room (voice %.0f, room %.0f, needs %.1f× the room)".format(peak, floor, s.ratio)
        }
        if (!confidentEnough(resultJson, s.minConf)) return "words not clear enough (needs %.0f%% sure)".format(s.minConf * 100)
        return "accepted"
    }

    /**
     * Is this recogniser result the wake phrase? "hey jarvis" must come first, and
     * the only thing allowed after it is a short run of unknown words ("[unk]"):
     * that is what "Hey Jarvis, yahan se Lakhimpur kitni door hai" said in one
     * breath looks like to a recogniser that only knows the two words. Anything
     * else (real words before it or between, or a long sentence after it, as TV
     * dialogue has) is not a wake.
     */
    fun isWakePhrase(resultJson: String): Boolean {
        val text = try {
            JSONObject(resultJson).optString("text", "")
        } catch (_: Throwable) {
            return false
        }
        val t = text.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (t.size < 2 || t[0] != "hey" || t[1] != "jarvis") return false
        val rest = t.drop(2)
        return rest.size <= MAX_TRAILING_UNK && rest.all { it == "[unk]" }
    }

    /** Current estimate of the room's loudness (RMS), for the speech gate. */
    fun floorLevel(): Double = max(floor, MIN_FLOOR)

    fun debug(): String = "peak=%.0f floor=%.0f".format(peak, floor)

    /** Only "hey" and "jarvis" must be confident; trailing [unk] words have no confidence worth checking. */
    private fun confidentEnough(resultJson: String, minConf: Double): Boolean {
        return try {
            val arr = JSONObject(resultJson).optJSONArray("result") ?: return true // no per-word data
            if (arr.length() == 0) return false
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val w = o.optString("word", "")
                if ((w == "hey" || w == "jarvis") && o.optDouble("conf", 1.0) < minConf) return false
            }
            true
        } catch (_: Throwable) {
            true
        }
    }

    enum class Level(val key: String, val ratio: Double, val minConf: Double) {
        // Strict used to need 2.8× the room and 90% sure on every word, which a
        // normal voice at arm's length with an Indian accent often missed.
        RELAXED("relaxed", 1.5, 0.45),
        NORMAL("normal", 1.8, 0.65),
        STRICT("strict", 2.4, 0.80);

        companion object {
            fun of(key: String) = values().firstOrNull { it.key == key } ?: STRICT
        }
    }

    companion object {
        private const val MIN_FLOOR = 20.0
        private const val ABS_MIN = 150.0
        private const val MAX_TRAILING_UNK = 4

        fun rms(buf: ShortArray, n: Int): Double {
            if (n <= 0) return 0.0
            var sum = 0.0
            for (i in 0 until n) sum += buf[i].toDouble() * buf[i].toDouble()
            return sqrt(sum / n)
        }
    }
}
