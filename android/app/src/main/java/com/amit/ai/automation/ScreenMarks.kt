package com.amit.ai.automation

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import org.json.JSONArray
import org.json.JSONObject

/**
 * Numbered screen elements: the last list the model was shown.
 *
 * `get_screen_marks` reads the screen and numbers every tappable element
 * 1..N (reading order). `tap_index` later names one of those numbers; the phone
 * re-finds the element on the live screen (MarkPolicy.matchLive) before it
 * touches anything. Only plain values are stored here, never accessibility
 * nodes (they go stale the moment the UI redraws).
 *
 * The old tools (tap_element, tap_at, get_clickable_elements) are untouched and
 * stay the fallback.
 */
object ScreenMarks {

    const val MAX_MARKS = 120

    /** A list older than this is not trusted any more: ask the model to read again. */
    const val MAX_AGE_MS = 120_000L

    class Mark(val index: Int, val node: AccessibilityNodeHelper.UiNode) {
        val box: MarkPolicy.Box get() = toBox(node.bounds)
        val item: MarkPolicy.Item get() = MarkPolicy.Item(node.label, node.className, node.viewId, box)
    }

    class Snapshot(
        val packageName: String,
        val digest: String,
        val at: Long,
        val screenWidth: Int,
        val screenHeight: Int,
        val marks: List<Mark>,
    )

    @Volatile
    var current: Snapshot? = null
        private set

    fun toBox(r: Rect): MarkPolicy.Box = MarkPolicy.Box(r.left, r.top, r.right, r.bottom)

    fun clear() {
        current = null
    }

    /**
     * Elements worth a number: visible, enabled, not a password box, and
     * something a person could tap or type into. Containers that cover most of
     * the screen are skipped (they are not a precise target).
     */
    fun candidates(tree: AccessibilityNodeHelper.Tree, screen: Rect, limit: Int): List<AccessibilityNodeHelper.UiNode> {
        val screenArea = screen.width().toLong() * screen.height().toLong()
        val seen = HashSet<String>()
        return tree.nodes
            .asSequence()
            .filter {
                it.visible && it.enabled && !it.password &&
                    (it.clickable || it.editable || it.checkable) &&
                    it.bounds.width() > 0 && it.bounds.height() > 0
            }
            .filter { screenArea <= 0 || it.bounds.width().toLong() * it.bounds.height().toLong() * 10 < screenArea * 7 }
            .sortedWith(compareBy({ it.bounds.top }, { it.bounds.left }))
            .filter { seen.add("${it.bounds.left},${it.bounds.top},${it.bounds.right},${it.bounds.bottom}|${it.label}") }
            .take(limit)
            .toList()
    }

    /** Number the screen and remember it as the list `tap_index` refers to. */
    fun remember(tree: AccessibilityNodeHelper.Tree, screen: Rect, limit: Int = MAX_MARKS): Snapshot {
        val marks = candidates(tree, screen, limit.coerceIn(1, MAX_MARKS))
            .mapIndexed { i, n -> Mark(i + 1, n) }
        val snap = Snapshot(
            packageName = tree.packageName,
            digest = tree.digest,
            at = System.currentTimeMillis(),
            screenWidth = screen.width(),
            screenHeight = screen.height(),
            marks = marks,
        )
        current = snap
        return snap
    }

    private fun flags(n: AccessibilityNodeHelper.UiNode): String = buildList {
        if (n.clickable) add("clickable")
        if (n.editable) add("editable")
        if (n.checkable) add(if (n.checked) "checked" else "unchecked")
        if (n.selected) add("selected")
    }.joinToString(" ")

    /** One compact line per element: `[3] Button "Search" clickable (540,212)`. */
    fun line(m: Mark): String {
        val n = m.node
        val label = n.label.replace('"', '\'').take(60)
        return "[${m.index}] ${n.className.substringAfterLast('.')} \"$label\" ${flags(n)} (${m.box.cx},${m.box.cy})".replace("  ", " ")
    }

    fun markJson(m: Mark): JSONObject {
        val n = m.node
        return JSONObject()
            .put("index", m.index)
            .put("label", n.label.take(80))
            .put("class", n.className.substringAfterLast('.'))
            .put("clickable", n.clickable)
            .put("editable", n.editable)
            .put("checkable", n.checkable)
            .put("checked", n.checked)
            .put("x", m.box.cx)
            .put("y", m.box.cy)
            .put(
                "bounds",
                JSONObject().put("l", n.bounds.left).put("t", n.bounds.top)
                    .put("r", n.bounds.right).put("b", n.bounds.bottom),
            )
    }

    /** The shape both `get_screen_marks` and `tap_index` hand back to the model. */
    fun toJson(s: Snapshot, texts: List<String> = emptyList()): JSONObject {
        val arr = JSONArray()
        val lines = JSONArray()
        s.marks.forEach {
            arr.put(markJson(it))
            lines.put(line(it))
        }
        val t = JSONArray()
        texts.forEach { t.put(it) }
        return JSONObject()
            .put("package", s.packageName)
            .put("digest", s.digest)
            .put("screen_width", s.screenWidth)
            .put("screen_height", s.screenHeight)
            .put("count", s.marks.size)
            .put("lines", lines)
            .put("elements", arr)
            .put("texts", t)
    }

    /** Short plain texts on screen that are not controls: titles, prices, messages. */
    fun visibleTexts(tree: AccessibilityNodeHelper.Tree, limit: Int = 30): List<String> =
        tree.nodes
            .asSequence()
            .filter { it.visible && !it.password && !it.editable && !it.clickable && it.text.isNotBlank() }
            .sortedWith(compareBy({ it.bounds.top }, { it.bounds.left }))
            .map { it.text.replace(Regex("\\s+"), " ").trim().take(90) }
            .distinct()
            .take(limit)
            .toList()

    /* ------------------------------ marked picture --------------------------- */

    /**
     * Draw the numbered boxes of [snap] on [bitmap] (a mutable copy of the
     * screenshot). [scale] is picture pixels per real screen pixel.
     */
    fun paint(bitmap: Bitmap, snap: Snapshot, scale: Float) {
        val canvas = Canvas(bitmap)
        val w = bitmap.width
        val h = bitmap.height
        val textSize = (maxOf(w, h) / 55f).coerceIn(11f, 30f)
        val pad = textSize / 6f
        val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = maxOf(1.5f, textSize / 9f)
        }
        val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            this.textSize = textSize
            isFakeBoldText = true
        }
        val palette = intArrayOf(
            Color.rgb(230, 57, 70), Color.rgb(29, 120, 210), Color.rgb(22, 150, 90),
            Color.rgb(200, 110, 0), Color.rgb(140, 60, 190),
        )
        val placed = ArrayList<MarkPolicy.Box>(snap.marks.size)
        for (m in snap.marks) {
            val b = m.box
            val l = (b.l * scale).toInt().coerceIn(0, w)
            val t = (b.t * scale).toInt().coerceIn(0, h)
            val r = (b.r * scale).toInt().coerceIn(0, w)
            val bt = (b.b * scale).toInt().coerceIn(0, h)
            if (r - l < 2 || bt - t < 2) continue
            val color = palette[m.index % palette.size]
            stroke.color = color
            canvas.drawRect(l.toFloat(), t.toFloat(), r.toFloat(), bt.toFloat(), stroke)
            val label = m.index.toString()
            val tagW = (text.measureText(label) + 2 * pad).toInt()
            val tagH = (textSize + 2 * pad).toInt()
            val tag = MarkPolicy.placeTag(MarkPolicy.Box(l, t, r, bt), tagW, tagH, placed, w, h)
            placed.add(tag)
            fill.color = color
            canvas.drawRect(tag.l.toFloat(), tag.t.toFloat(), tag.r.toFloat(), tag.b.toFloat(), fill)
            canvas.drawText(label, tag.l + pad, tag.b - pad - textSize * 0.15f, text)
        }
    }
}
