package com.amit.ai.automation

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowManager
import org.json.JSONArray

/**
 * Draws on top of every app: highlight boxes, a pointer ring and short labels.
 * This is how "Skydive mode" teaches ("tap here") and shows where it is about
 * to act, the Android version of an on-screen annotation.
 *
 * It uses TYPE_ACCESSIBILITY_OVERLAY, a window type only an accessibility
 * service may add. That needs no "display over other apps" permission, and the
 * window is NOT_TOUCHABLE and NOT_FOCUSABLE: every touch goes straight through
 * to the app underneath, so it can never block the user or the agent's own taps.
 *
 * All view work happens on the main thread. Nothing here throws to the caller.
 */
object AnnotationOverlay {

    data class Mark(
        val left: Float,
        val top: Float,
        val right: Float,
        val bottom: Float,
        val label: String,
        /** "box" (default) or "point" — a ring around the centre of the rectangle. */
        val kind: String,
    )

    private const val MAX_MARKS = 12
    private const val MAX_LABEL = 60
    private const val MIN_MS = 600L
    private const val MAX_MS = 20_000L

    private val main = Handler(Looper.getMainLooper())

    private var view: OverlayView? = null
    private var windowManager: WindowManager? = null
    private var removeRunnable: Runnable? = null

    /** Parse the JSON the JS layer sends: [{l,t,r,b,label?,kind?}, …] in real screen pixels. */
    fun parse(json: String): List<Mark> {
        val out = ArrayList<Mark>()
        val arr = JSONArray(json)
        for (i in 0 until minOf(arr.length(), MAX_MARKS)) {
            val o = arr.optJSONObject(i) ?: continue
            val l = o.optDouble("l", Double.NaN)
            val t = o.optDouble("t", Double.NaN)
            val r = o.optDouble("r", l)
            val b = o.optDouble("b", t)
            if (l.isNaN() || t.isNaN() || r.isNaN() || b.isNaN()) continue
            out.add(
                Mark(
                    left = minOf(l, r).toFloat(),
                    top = minOf(t, b).toFloat(),
                    right = maxOf(l, r).toFloat(),
                    bottom = maxOf(t, b).toFloat(),
                    label = o.optString("label", "").trim().take(MAX_LABEL),
                    kind = if (o.optString("kind", "box") == "point") "point" else "box",
                ),
            )
        }
        return out
    }

    /** Replace whatever is drawn with [marks] for [durationMs]. */
    fun show(service: AccessibilityService?, marks: List<Mark>, durationMs: Long) {
        if (service == null || marks.isEmpty()) return
        val ms = durationMs.coerceIn(MIN_MS, MAX_MS)
        main.post {
            try {
                ensureView(service)
                view?.setMarks(marks)
                scheduleRemoval(ms)
            } catch (_: Throwable) {
                removeNow()
            }
        }
    }

    /** A short expanding ring where the agent just tapped. */
    fun pulse(service: AccessibilityService?, x: Int, y: Int) {
        show(
            service,
            listOf(Mark(x.toFloat(), y.toFloat(), x.toFloat(), y.toFloat(), "", "point")),
            900,
        )
    }

    fun clear() {
        main.post { removeNow() }
    }

    /* ------------------------------ internals ------------------------------ */

    private fun ensureView(service: AccessibilityService) {
        if (view != null) return
        val wm = service.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val v = OverlayView(service)
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        )
        wm.addView(v, lp)
        windowManager = wm
        view = v
    }

    private fun scheduleRemoval(ms: Long) {
        removeRunnable?.let { main.removeCallbacks(it) }
        val r = Runnable { removeNow() }
        removeRunnable = r
        main.postDelayed(r, ms)
    }

    private fun removeNow() {
        removeRunnable?.let { main.removeCallbacks(it) }
        removeRunnable = null
        val v = view
        view = null
        if (v != null) {
            try {
                windowManager?.removeViewImmediate(v)
            } catch (_: Throwable) {
            }
        }
        windowManager = null
    }

    private class OverlayView(ctx: Context) : View(ctx) {
        private var marks: List<Mark> = emptyList()
        private val density = ctx.resources.displayMetrics.density
        private val accent = Color.parseColor("#FFB300")

        private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = accent
            strokeWidth = 3f * density
        }
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(44, 255, 179, 0)
        }
        private val pill = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(235, 24, 24, 28)
        }
        private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 14f * density
            isFakeBoldText = true
        }

        fun setMarks(next: List<Mark>) {
            marks = next
            invalidate()
        }

        override fun onDraw(canvas: Canvas) {
            // The overlay is full-screen in screen coordinates, so mark pixels line up directly.
            val loc = IntArray(2)
            getLocationOnScreen(loc)
            canvas.save()
            canvas.translate(-loc[0].toFloat(), -loc[1].toFloat())
            val pad = 4f * density
            for (m in marks) {
                if (m.kind == "point") {
                    val cx = (m.left + m.right) / 2f
                    val cy = (m.top + m.bottom) / 2f
                    canvas.drawCircle(cx, cy, 30f * density, fill)
                    canvas.drawCircle(cx, cy, 30f * density, stroke)
                    canvas.drawCircle(cx, cy, 5f * density, Paint(stroke).apply { style = Paint.Style.FILL })
                } else {
                    val rect = RectF(m.left - pad, m.top - pad, m.right + pad, m.bottom + pad)
                    val r = 10f * density
                    canvas.drawRoundRect(rect, r, r, fill)
                    canvas.drawRoundRect(rect, r, r, stroke)
                }
                if (m.label.isNotEmpty()) drawLabel(canvas, m)
            }
            canvas.restore()
        }

        private fun drawLabel(canvas: Canvas, m: Mark) {
            val padX = 10f * density
            val padY = 6f * density
            val w = text.measureText(m.label) + padX * 2
            val fm = text.fontMetrics
            val h = (fm.descent - fm.ascent) + padY * 2
            var x = (m.left + m.right) / 2f - w / 2f
            x = x.coerceIn(4f * density, maxOf(4f * density, width - w - 4f * density))
            // Prefer above the box; if there is no room, put it below.
            var y = m.top - h - 8f * density
            if (y < 4f * density) y = m.bottom + 8f * density
            canvas.drawRoundRect(RectF(x, y, x + w, y + h), h / 2f, h / 2f, pill)
            canvas.drawText(m.label, x + padX, y + padY - fm.ascent, text)
        }
    }
}
