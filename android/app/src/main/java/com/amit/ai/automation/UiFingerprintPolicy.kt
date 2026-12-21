package com.amit.ai.automation

import java.util.Locale
import kotlin.math.hypot

/**
 * Zero-AI fast playbook: pure rules (no Android types, JVM-tested in UiFingerprintPolicyTest).
 *
 * A playbook step is a light UI fingerprint of the control that was tapped: view id, text, class,
 * a structural screen hash and the control's RELATIVE position/size (0..1 of the screen). No screenshots
 * are ever stored. A repeated flow replays by re-finding each fingerprint on the live accessibility
 * tree, so a common action runs with no Gemini call at all.
 *
 * Coordinates are hints only: a step is tapped only when a fresh, visible, enabled node matched the
 * fingerprint on the live screen (same promise as VerifiedVisualMemory).
 */
object UiFingerprintPolicy {

    const val MAX_STEPS = 30
    const val MAX_FLOWS = 40
    /** After this many failed replays in a row the flow is quarantined until it is re-recorded. */
    const val QUARANTINE_AFTER_FAILS = 3

    /** Position hints are relative so a different density / rotation does not break a flow. */
    private const val TIGHT = 0.12
    private const val LOOSE = 0.25
    /** Two look-alike candidates closer than this to each other are "ambiguous": tap nothing. */
    private const val AMBIGUOUS_GAP = 0.02

    data class Fingerprint(
        val viewId: String,
        val text: String,
        val className: String,
        val screenHash: String,
        val relX: Double,
        val relY: Double,
        val relW: Double,
        val relH: Double,
    )

    data class Step(val packageName: String, val fp: Fingerprint)

    enum class How { ID_AND_TEXT, ID_ONLY, TEXT_ONLY, HEALED_TEXT }

    data class Match(val liveIndex: Int, val how: How, val distance: Double)

    private fun norm(s: String): String = s.lowercase(Locale.ROOT).replace(Regex("\\s+"), " ").trim()

    private fun dist(a: Fingerprint, b: Fingerprint): Double = hypot(a.relX - b.relX, a.relY - b.relY)

    /**
     * Stable structure hash of a screen: the set of resource ids on it, order-free and text-free, so
     * "the same screen with a different headline" hashes the same. Non-cryptographic on purpose (FNV-1a).
     */
    fun structureHash(viewIds: Collection<String>): String {
        var h = -0x340d631b7bdddcdbL // 0xcbf29ce484222325
        for (id in viewIds.map { it.trim() }.filter { it.isNotEmpty() }.toSortedSet()) {
            for (c in id) { h = h xor c.code.toLong(); h *= 0x100000001b3L }
            h = h xor 0x1fL; h *= 0x100000001b3L
        }
        return java.lang.Long.toHexString(h)
    }

    fun make(
        viewId: String, text: String, className: String, screenHash: String,
        left: Int, top: Int, right: Int, bottom: Int, screenW: Int, screenH: Int,
    ): Fingerprint? {
        if (screenW <= 0 || screenH <= 0 || right <= left || bottom <= top) return null
        return Fingerprint(
            viewId = viewId.trim().take(160),
            text = text.trim().take(80),
            className = className.substringAfterLast('.').take(60),
            screenHash = screenHash,
            relX = ((left + right) / 2.0) / screenW,
            relY = ((top + bottom) / 2.0) / screenH,
            relW = (right - left).toDouble() / screenW,
            relH = (bottom - top).toDouble() / screenH,
        )
    }

    /** A step worth keeping must be identifiable by something other than where it is. */
    fun isRecordable(fp: Fingerprint, password: Boolean, risky: Boolean): Boolean =
        !password && !risky && (fp.viewId.isNotBlank() || fp.text.isNotBlank())

    /**
     * Exact-ish match of [fp] among [live] (same fingerprint shape). Order of trust:
     * id+text, id only (text is dynamic), text only (an app update renamed the id).
     * Returns null on drift or when several look-alikes cannot be told apart.
     */
    fun matchLive(fp: Fingerprint, live: List<Fingerprint>): Match? {
        val ft = norm(fp.text)
        data class C(val i: Int, val how: How, val d: Double)
        val cands = ArrayList<C>()
        for ((i, c) in live.withIndex()) {
            val d = dist(fp, c)
            val idEq = fp.viewId.isNotBlank() && c.viewId == fp.viewId
            val tEq = ft.isNotEmpty() && norm(c.text) == ft
            when {
                idEq && tEq -> if (d <= LOOSE) cands.add(C(i, How.ID_AND_TEXT, d))
                idEq && c.className == fp.className -> if (d <= TIGHT) cands.add(C(i, How.ID_ONLY, d))
                tEq && c.className == fp.className -> if (d <= TIGHT) cands.add(C(i, How.TEXT_ONLY, d))
            }
        }
        if (cands.isEmpty()) return null
        val bestHow = cands.minOf { it.how.ordinal }
        val pool = cands.filter { it.how.ordinal == bestHow }.sortedBy { it.d }
        if (pool.size > 1 && pool[1].d - pool[0].d < AMBIGUOUS_GAP) return null
        val b = pool[0]
        return Match(b.i, b.how, b.d)
    }

    /**
     * Local self-heal for ONE broken step, before any vision call: the same control after an app update
     * usually keeps most of its words and its rough place. Needs word overlap >= 0.6, same class and a
     * position within LOOSE. Never used when there is no text to compare.
     */
    fun relocate(fp: Fingerprint, live: List<Fingerprint>): Match? {
        val want = words(fp.text)
        if (want.isEmpty()) return null
        val scored = live.withIndex().mapNotNull { (i, c) ->
            if (c.className != fp.className) return@mapNotNull null
            val got = words(c.text)
            if (got.isEmpty()) return@mapNotNull null
            val j = want.intersect(got).size.toDouble() / want.union(got).size.toDouble()
            val d = dist(fp, c)
            if (j >= 0.6 && d <= LOOSE) Triple(i, j, d) else null
        }.sortedWith(compareByDescending<Triple<Int, Double, Double>> { it.second }.thenBy { it.third })
        if (scored.isEmpty()) return null
        if (scored.size > 1 && scored[0].second - scored[1].second < 0.05 && scored[1].third - scored[0].third < AMBIGUOUS_GAP) return null
        return Match(scored[0].first, How.HEALED_TEXT, scored[0].third)
    }

    private fun words(s: String): Set<String> = norm(s).split(' ', '-', '_', ':', ',').filter { it.length > 1 }.toSet()

    /** Flow names are the user's own words; keep them short and filesystem/JSON safe. */
    fun cleanFlowName(raw: String): String =
        raw.lowercase(Locale.ROOT).trim().replace(Regex("[^\\p{L}\\p{N}]+"), "_").trim('_').take(40)

    /** Status after a replay result: three failures in a row quarantine the flow. */
    fun statusAfter(consecutiveFails: Int): String =
        if (consecutiveFails >= QUARANTINE_AFTER_FAILS) "quarantined" else "verified"
}
