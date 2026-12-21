package com.amit.ai.automation

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.graphics.Bitmap
import android.os.Build
import android.util.Base64
import android.view.Display
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/**
 * Eyes for "Skydive mode": one JPEG frame of what is on the screen right now.
 *
 * It uses AccessibilityService.takeScreenshot (Android 11+), so there is no
 * MediaProjection consent dialog, no extra foreground service and no recording
 * indicator. It rides on the accessibility service the user already enabled for
 * Action Mode, and it is refused by Android itself for FLAG_SECURE windows
 * (banking apps, DRM video, AmitAI's own "Block screenshots" setting).
 *
 * Safety, enforced here and not by the model:
 *  - Action Mode must be on and the service bound.
 *  - A frame is never produced while a password field is on screen, on a
 *    system/permission screen, on a financial app, or when the same sensitive
 *    text rules as the automation engine match (see AutomationPolicy).
 *  - AmitAI's own screen is never captured (it would only echo the voice UI).
 *
 * The reply is always a JSON envelope: { ok, error_code, message, data }.
 * `data.unchanged` means "same picture as lastHash, nothing was encoded".
 */
object ScreenVision {

    private val worker = Executors.newSingleThreadExecutor { r ->
        Thread(r, "amit-screen-vision").apply { isDaemon = true }
    }

    // Android's own error numbers for takeScreenshot. Spelled as numbers so a
    // newer/older SDK constant name can never break the build.
    private const val ERR_INTERNAL = 1
    private const val ERR_NO_ACCESS = 2
    private const val ERR_TOO_FAST = 3
    private const val ERR_BAD_DISPLAY = 4
    private const val ERR_BAD_WINDOW = 5
    private const val ERR_SECURE_WINDOW = 6

    fun supported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

    /** True when Android granted this service the screenshot capability. */
    fun canTakeScreenshot(service: AccessibilityService?): Boolean {
        if (service == null || !supported()) return false
        return try {
            (service.serviceInfo.capabilities and AccessibilityServiceInfo.CAPABILITY_CAN_TAKE_SCREENSHOT) != 0
        } catch (_: Throwable) {
            false
        }
    }

    private fun envelope(ok: Boolean, code: String?, message: String, data: JSONObject = JSONObject()): String =
        JSONObject()
            .put("ok", ok)
            .put("error_code", code ?: JSONObject.NULL)
            .put("message", message)
            .put("data", data)
            .toString()

    /**
     * Capture one frame. [reply] is called exactly once, from a worker thread.
     *
     * @param maxEdge   longest side of the JPEG in pixels (the screen is scaled down)
     * @param quality   JPEG quality 20..90
     * @param lastHash  hash from the previous frame; if the screen looks the same the
     *                  JPEG is not encoded and `data.unchanged` is true
     */
    fun capture(
        service: AccessibilityService?,
        ownPackage: String,
        maxEdge: Int,
        quality: Int,
        lastHash: String?,
        marked: Boolean = false,
        reply: (String) -> Unit,
    ) {
        if (service == null || !AmitAccessibilityService.isConnected()) {
            reply(envelope(false, "permission_missing", "Accessibility is not connected."))
            return
        }
        if (!AutomationState.actionMode) {
            reply(envelope(false, "action_mode_off", "Action Mode is off."))
            return
        }
        if (!supported()) {
            reply(envelope(false, "needs_android_11", "Screen vision needs Android 11 or newer."))
            return
        }
        if (!canTakeScreenshot(service)) {
            reply(
                envelope(
                    false,
                    "capability_missing",
                    "Android has not granted the screenshot capability yet. Turn the AmitAI accessibility " +
                        "service off and on once in Settings › Accessibility.",
                ),
            )
            return
        }

        val svc = service as? AmitAccessibilityService
        worker.execute {
            try {
                val blocked = safetyReason(svc, ownPackage)
                if (blocked != null) {
                    reply(envelope(false, blocked.first, blocked.second))
                    return@execute
                }
                var useMarks = false
                if (marked && svc != null) {
                    // Number the screen right before the picture, so the numbers drawn on it
                    // are the same ones tap_index will use.
                    val tree = AccessibilityNodeHelper.read(svc)
                    if (tree != null) {
                        ScreenMarks.remember(tree, AutomationManager.screenBounds(svc))
                        useMarks = true
                    }
                }
                takeShot(
                    service, maxEdge.coerceIn(256, 1600), quality.coerceIn(20, 90),
                    if (useMarks) null else lastHash, useMarks, reply,
                )
            } catch (t: Throwable) {
                reply(envelope(false, "native_error", "${t.javaClass.simpleName}: ${t.message ?: "no detail"}"))
            }
        }
    }

    /** (error_code, message) when this screen must not be sent, else null. */
    private fun safetyReason(service: AmitAccessibilityService?, ownPackage: String): Pair<String, String>? {
        if (service == null) return null
        val tree = AccessibilityNodeHelper.read(service) ?: return null // unreadable: Android still guards secure windows
        val pkg = tree.packageName
        if (pkg.isNotBlank() && pkg == ownPackage) {
            return "own_app" to "AmitAI itself is in front; nothing useful to look at."
        }
        if (tree.hasPassword) {
            return "sensitive_screen" to "A password field is on screen, so the screen is not shared."
        }
        val texts = tree.nodes.map { it.label }.filter { it.isNotBlank() }.take(120)
        val reason = AutomationPolicy.screenSensitivity(pkg, texts, tree.hasPassword)
        if (reason != null) return "sensitive_screen" to reason
        return null
    }

    private fun takeShot(
        service: AccessibilityService,
        maxEdge: Int,
        quality: Int,
        lastHash: String?,
        useMarks: Boolean,
        reply: (String) -> Unit,
    ) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            reply(envelope(false, "needs_android_11", "Screen vision needs Android 11 or newer."))
            return
        }
        service.takeScreenshot(
            Display.DEFAULT_DISPLAY,
            worker,
            object : AccessibilityService.TakeScreenshotCallback {
                override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                    try {
                        reply(encode(result, maxEdge, quality, lastHash, useMarks))
                    } catch (t: Throwable) {
                        reply(envelope(false, "encode_failed", "${t.javaClass.simpleName}: ${t.message ?: "no detail"}"))
                    }
                }

                override fun onFailure(errorCode: Int) {
                    val (code, msg) = when (errorCode) {
                        ERR_TOO_FAST -> "too_fast" to "Screenshots are rate-limited by Android; try again shortly."
                        ERR_SECURE_WINDOW -> "secure_window" to "This window is protected from screenshots by the app."
                        ERR_NO_ACCESS -> "permission_missing" to "Android refused the screenshot capability."
                        ERR_BAD_DISPLAY -> "invalid_display" to "The display could not be captured."
                        ERR_BAD_WINDOW -> "invalid_window" to "The window could not be captured."
                        ERR_INTERNAL -> "internal_error" to "Android could not take the screenshot."
                        else -> "screenshot_failed" to "Screenshot failed (code $errorCode)."
                    }
                    reply(envelope(false, code, msg))
                }
            },
        )
    }

    private fun encode(
        result: AccessibilityService.ScreenshotResult,
        maxEdge: Int,
        quality: Int,
        lastHash: String?,
        useMarks: Boolean,
    ): String {
        val buffer = result.hardwareBuffer
        var hardware: Bitmap? = null
        var soft: Bitmap? = null
        var scaled: Bitmap? = null
        var painted: Bitmap? = null
        try {
            hardware = Bitmap.wrapHardwareBuffer(buffer, result.colorSpace)
                ?: return envelope(false, "encode_failed", "The screenshot buffer could not be read.")
            soft = hardware.copy(Bitmap.Config.ARGB_8888, false)
                ?: return envelope(false, "encode_failed", "The screenshot could not be copied.")
            val screenW = soft.width
            val screenH = soft.height

            val hash = fingerprint(soft)
            val base = JSONObject()
                .put("hash", hash)
                .put("screen_width", screenW)
                .put("screen_height", screenH)
            if (lastHash != null && lastHash == hash) {
                return envelope(true, null, "Screen unchanged.", base.put("unchanged", true))
            }

            val longest = maxOf(screenW, screenH)
            val scale = if (longest > maxEdge) maxEdge.toFloat() / longest else 1f
            val w = maxOf(1, (screenW * scale).toInt())
            val h = maxOf(1, (screenH * scale).toInt())
            scaled = if (scale < 1f) Bitmap.createScaledBitmap(soft, w, h, true) else soft

            var toEncode: Bitmap = scaled
            val snap = if (useMarks) ScreenMarks.current else null
            if (snap != null && snap.marks.isNotEmpty()) {
                // A mutable copy: the screenshot itself is read-only.
                painted = scaled.copy(Bitmap.Config.ARGB_8888, true)
                if (painted != null) {
                    ScreenMarks.paint(painted, snap, scaled.width.toFloat() / screenW)
                    toEncode = painted
                }
            }
            val out = ByteArrayOutputStream(48 * 1024)
            toEncode.compress(Bitmap.CompressFormat.JPEG, quality, out)
            val bytes = out.toByteArray()
            val data = base
                .put("unchanged", false)
                .put("width", scaled.width)
                .put("height", scaled.height)
                .put("bytes", bytes.size)
                .put("mime", "image/jpeg")
                .put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP))
            if (snap != null && toEncode !== scaled) {
                // The numbers drawn on the picture, so the model can read the list too.
                data.put("marks", ScreenMarks.toJson(snap))
            }
            return envelope(true, null, if (toEncode !== scaled) "Marked frame captured." else "Frame captured.", data)
        } finally {
            painted?.recycle()
            if (scaled != null && scaled !== soft) scaled.recycle()
            soft?.recycle()
            hardware?.recycle()
            try {
                buffer.close()
            } catch (_: Throwable) {
            }
        }
    }

    /**
     * Cheap "did the picture change" fingerprint: a 24x40 thumbnail, each channel
     * reduced to 4 bits so tiny noise (a blinking cursor, a clock second) does
     * not look like a new screen. Not cryptographic, only for de-duplication.
     */
    private fun fingerprint(bitmap: Bitmap): String {
        val thumb = Bitmap.createScaledBitmap(bitmap, 24, 40, false)
        val px = IntArray(24 * 40)
        thumb.getPixels(px, 0, 24, 0, 0, 24, 40)
        if (thumb !== bitmap) thumb.recycle()
        var h = -3750763034362895579L // FNV-1a 64 offset basis
        for (p in px) {
            val q = ((p shr 20) and 0xF) or (((p shr 12) and 0xF) shl 4) or (((p shr 4) and 0xF) shl 8)
            h = (h xor q.toLong()) * 1099511628211L
        }
        return java.lang.Long.toHexString(h)
    }
}
