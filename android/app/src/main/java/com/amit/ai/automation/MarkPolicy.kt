package com.amit.ai.automation

import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * Pure logic for numbered-element taps ("tap_index") and the smart settle wait.
 *
 * No Android types on purpose: everything here runs in plain JVM unit tests
 * (MarkPolicyTest). The idea is borrowed from OpenPhoneUse (MIT,
 * github.com/joungminsung/OpenPhoneUse): the model names an element by its
 * number instead of guessing pixels, and the phone re-finds that element on the
 * LIVE screen right before touching it. If the element is gone, nothing is
 * tapped and the model gets the fresh screen instead.
 */
object MarkPolicy {

    data class Box(val l: Int, val t: Int, val r: Int, val b: Int) {
        val width: Int get() = r - l
        val height: Int get() = b - t
        val cx: Int get() = (l + r) / 2
        val cy: Int get() = (t + b) / 2
        val area: Long get() = max(0, width).toLong() * max(0, height).toLong()

        fun overlaps(o: Box): Boolean = l < o.r && o.l < r && t < o.b && o.t < b
    }

    /** What identifies an element between two reads of the screen. */
    data class Item(val label: String, val className: String, val viewId: String, val box: Box)

    data class Match(val liveIndex: Int, val movedPx: Int)

    private fun norm(s: String): String = s.lowercase().replace(Regex("\\s+"), " ").trim()

    fun iou(a: Box, b: Box): Double {
        val il = max(a.l, b.l)
        val it = max(a.t, b.t)
        val ir = min(a.r, b.r)
        val ib = min(a.b, b.b)
        if (ir <= il || ib <= it) return 0.0
        val inter = (ir - il).toLong() * (ib - it).toLong()
        val union = a.area + b.area - inter
        return if (union <= 0) 0.0 else inter.toDouble() / union.toDouble()
    }

    /** Is [c] the same control as [old], judged by label, class and resource id? */
    fun sameIdentity(old: Item, c: Item): Boolean {
        val ol = norm(old.label)
        val cl = norm(c.label)
        return when {
            old.viewId.isNotBlank() && c.viewId == old.viewId && ol == cl -> true
            ol.isNotEmpty() && ol == cl && c.className == old.className -> true
            // No label and no id: only the same place counts as "the same control".
            ol.isEmpty() && old.viewId.isBlank() &&
                c.className == old.className && iou(old.box, c.box) >= 0.6 -> true
            else -> false
        }
    }

    /**
     * Find [old] again in [live]. One candidate may have moved up to [loosePx]
     * (a list that scrolled a little). With several look-alikes ("Play", "Add")
     * the nearest one must still be within [tightPx] of where it was, otherwise
     * we would tap a neighbour: that returns null and the caller re-reads.
     */
    fun matchLive(old: Item, live: List<Item>, tightPx: Int, loosePx: Int): Match? {
        val found = ArrayList<Pair<Int, Int>>(4) // liveIndex to distance
        for ((i, c) in live.withIndex()) {
            if (!sameIdentity(old, c)) continue
            val d = hypot((c.box.cx - old.box.cx).toDouble(), (c.box.cy - old.box.cy).toDouble()).toInt()
            found.add(i to d)
        }
        if (found.isEmpty()) return null
        found.sortBy { it.second }
        val best = found[0]
        val limit = if (found.size == 1) loosePx else tightPx
        return if (best.second <= limit) Match(best.first, best.second) else null
    }

    /* ------------------------------ settle wait ----------------------------- */

    enum class Settled { NO_CHANGE, QUIET, CAP }

    /**
     * When has the screen settled after an action?
     *  - no UI change at all within [firstEventMs]: the action had no visible effect;
     *  - the last UI change is [quietMs] old: the screen has stopped moving;
     *  - [capMs] passed: give up waiting.
     * Returns null while we should keep waiting. [lastChangeAt] is null when no UI
     * change has been seen since [start].
     */
    fun settleDecision(
        start: Long,
        now: Long,
        lastChangeAt: Long?,
        firstEventMs: Long,
        quietMs: Long,
        capMs: Long,
    ): Settled? {
        val elapsed = now - start
        if (elapsed >= capMs) return Settled.CAP
        if (lastChangeAt == null) return if (elapsed >= firstEventMs) Settled.NO_CHANGE else null
        return if (now - lastChangeAt >= quietMs) Settled.QUIET else null
    }

    /* ------------------------------ tag layout ------------------------------ */

    /**
     * Where the number tag of a marked screenshot goes: the first corner of
     * [box] whose tag covers no tag already placed (falls back to the first).
     */
    fun placeTag(box: Box, tagW: Int, tagH: Int, placed: List<Box>, imgW: Int, imgH: Int): Box {
        val corners = listOf(
            box.l to box.t,
            box.r - tagW to box.t,
            box.l to box.b - tagH,
            box.r - tagW to box.b - tagH,
            box.l to box.t - tagH,
        ).map { (x, y) ->
            val l = x.coerceIn(0, max(0, imgW - tagW))
            val t = y.coerceIn(0, max(0, imgH - tagH))
            Box(l, t, l + tagW, t + tagH)
        }
        return corners.firstOrNull { c -> placed.none { it.overlaps(c) } } ?: corners.first()
    }
}
