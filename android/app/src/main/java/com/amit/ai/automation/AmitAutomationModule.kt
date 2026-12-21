package com.amit.ai.automation

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONObject

/**
 * The bridge: JavaScript ←→ AutomationManager.
 *
 * Follows the conventions the other AmitAI modules already use (AmitVoice,
 * AmitAssistant, AmitScheduler): one module per feature, Promise-based, every
 * method guarded, and events pushed through AssistantBus. It does not invent a
 * second event system.
 *
 * Every result is a JSON **string** in the AutomationResult envelope, so the
 * agent gets the same structure it would get from any other tool, and a native
 * crash can never be mistaken for a successful action.
 */
class AmitAutomationModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    init {
        AutomationState.load(ctx)
    }

    override fun getName() = "AmitAutomation"

    private fun reply(promise: Promise, json: String) {
        try {
            promise.resolve(json)
        } catch (e: Throwable) {
            promise.reject("automation_reply", e)
        }
    }

    private fun invalid(action: String, message: String): String =
        AutomationResult.failed(action, message, "invalid_argument").toJsonString()

    private fun submit(promise: Promise, action: AutomationAction) {
        AutomationManager.submit(ctx, action) { json -> reply(promise, json) }
    }

    private fun statusJson(): String {
        val data = AutomationState.stateJson().apply {
            put("permission_enabled", AutomationManager.permissionEnabled(ctx))
            put("service_connected", AmitAccessibilityService.isConnected())
            put("notification_allowed", notificationsAllowed())
            put("foreground_service", AutomationService.running)
            put("idle_ms", AutomationManager.idleMs())
        }
        return AutomationResult
            .success("get_automation_status", "Automation status read.", data)
            .toJsonString()
    }

    private fun notificationsAllowed(): Boolean =
        if (Build.VERSION.SDK_INT >= 33) {
            ctx.checkSelfPermission("android.permission.POST_NOTIFICATIONS") == 0
        } else {
            true
        }

    /* -------------------------------- status -------------------------------- */

    @ReactMethod
    fun status(promise: Promise) = reply(promise, statusJson())

    @ReactMethod
    fun history(promise: Promise) {
        try {
            promise.resolve(AutomationState.historyJson().toString())
        } catch (e: Throwable) {
            promise.reject("history", e)
        }
    }

    @ReactMethod
    fun clearHistory(promise: Promise) {
        try {
            AutomationState.clearHistory(ctx)
            promise.resolve(AutomationState.historyJson().toString())
        } catch (e: Throwable) {
            promise.reject("clear_history", e)
        }
    }

    /* ------------------------------- session -------------------------------- */

    @ReactMethod
    fun setActionMode(enabled: Boolean, promise: Promise) {
        try {
            AutomationState.setEnabled(ctx, enabled)
            if (enabled) {
                // Re-enabling is an explicit human act: it clears a previous
                // emergency stop or safety block. Nothing else does.
                AutomationManager.clearStop(ctx)
            } else {
                AutomationManager.stop(ctx, "Action Mode switched off")
                AutomationService.stop(ctx)
            }
            reply(promise, statusJson())
        } catch (e: Throwable) {
            promise.reject("action_mode", e)
        }
    }

    /**
     * A new agent turn: clears a previous emergency stop so the model may act
     * again, but only because the user just asked for something.
     */
    @ReactMethod
    fun beginSession(promise: Promise) {
        try {
            if (!AutomationState.actionMode) {
                reply(
                    promise,
                    AutomationResult.blocked(
                        "begin_session",
                        "Action Mode is off.",
                        "action_mode_off",
                    ).toJsonString(),
                )
                return
            }
            AutomationManager.clearStop(ctx)
            AutomationManager.beginSession(ctx)
            reply(promise, statusJson())
        } catch (e: Throwable) {
            promise.reject("begin_session", e)
        }
    }

    @ReactMethod
    fun endSession(promise: Promise) {
        try {
            AutomationManager.endSession(ctx)
            reply(promise, statusJson())
        } catch (e: Throwable) {
            promise.reject("end_session", e)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        try {
            val r = AutomationManager.stop(ctx, "Stopped by the user")
            reply(promise, r.toJsonString())
        } catch (e: Throwable) {
            promise.reject("stop", e)
        }
    }

    /** The user's answer to a confirmation prompt. */
    @ReactMethod
    fun confirm(id: String, approved: Boolean, promise: Promise) {
        try {
            val ok = AutomationManager.answerConfirmation(id, approved)
            val map = Arguments.createMap()
            map.putBoolean("ok", ok)
            map.putBoolean("approved", approved)
            map.putString("id", id)
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("confirm", e)
        }
    }


    /* ------------------------ visual navigation tree ----------------------- */

    @ReactMethod
    fun startVisualTeachMode(promise: Promise) {
        try {
            if (!AmitAccessibilityService.isConnected()) {
                promise.resolve(AutomationResult.failed("start_visual_teach_mode",
                    "Enable AmitAI Accessibility before Teach Mode.", "permission_missing").toJsonString())
                return
            }
            promise.resolve(AutomationResult.success("start_visual_teach_mode",
                "Visual Teach Mode enabled.", VisualNavigationTree.startTeachMode(ctx)).toJsonString())
        } catch (e: Throwable) { promise.reject("visual_teach_start", e) }
    }

    @ReactMethod
    fun stopVisualTeachMode(promise: Promise) {
        try {
            promise.resolve(AutomationResult.success("stop_visual_teach_mode",
                "Visual Teach Mode disabled.", VisualNavigationTree.stopTeachMode(ctx)).toJsonString())
        } catch (e: Throwable) { promise.reject("visual_teach_stop", e) }
    }

    @ReactMethod
    fun captureVisualScreen(screenName: String, parentScreenId: String?, enteredBy: String?, promise: Promise) {
        try {
            if (!AmitAccessibilityService.isConnected()) {
                promise.resolve(AutomationResult.failed("capture_visual_screen",
                    "Accessibility service is not connected.", "permission_missing").toJsonString())
                return
            }
            val service = AmitAccessibilityService.current()
            val tree = service?.let { AccessibilityNodeHelper.read(it) }
            if (tree == null) {
                promise.resolve(AutomationResult.failed("capture_visual_screen",
                    "Current screen is not readable; nothing was saved.", "screen_unreadable").toJsonString())
                return
            }
            val metrics = ctx.resources.displayMetrics
            val appLabel = try {
                val info = ctx.packageManager.getApplicationInfo(tree.packageName, 0)
                ctx.packageManager.getApplicationLabel(info).toString()
            } catch (_: Throwable) { tree.packageName }
            val saved = VisualNavigationTree.capture(ctx, tree, screenName,
                parentScreenId?.takeIf { it.isNotBlank() }, enteredBy?.takeIf { it.isNotBlank() },
                metrics.widthPixels, metrics.heightPixels, appLabel)
            val ok = saved.optBoolean("ok", false)
            promise.resolve(if (ok) AutomationResult.success("capture_visual_screen",
                "Screen captured into the app navigation tree.", saved).toJsonString()
            else AutomationResult.failed("capture_visual_screen", saved.optString("message", "Screen was not saved."),
                saved.optString("error_code", "capture_failed"), saved).toJsonString())
        } catch (e: Throwable) { promise.reject("visual_tree_capture", e) }
    }

    @ReactMethod
    fun getVisualNavigationTree(packageName: String?, promise: Promise) {
        try {
            val tree = VisualNavigationTree.getTree(ctx, packageName?.trim()?.takeIf { it.isNotEmpty() })
            promise.resolve(if (tree.optBoolean("ok", true)) AutomationResult.success("get_visual_navigation_tree",
                "Visual Navigation Tree read.", tree).toJsonString()
            else AutomationResult.failed("get_visual_navigation_tree", tree.optString("message"),
                tree.optString("error_code", "tree_not_found"), tree).toJsonString())
        } catch (e: Throwable) { promise.reject("visual_tree_read", e) }
    }

    @ReactMethod
    fun deleteVisualNavigationTree(packageName: String, promise: Promise) {
        try {
            val pkg = packageName.trim()
            if (pkg.isBlank() || !packageRegex.matches(pkg)) {
                promise.resolve(invalid("delete_visual_navigation_tree", "Give a valid Android package name.")); return
            }
            val removed = VisualNavigationTree.deleteTree(ctx, pkg)
            promise.resolve(AutomationResult.success("delete_visual_navigation_tree",
                if (removed) "App navigation tree deleted." else "No tree existed for this app.",
                org.json.JSONObject().put("deleted", removed).put("package", pkg)).toJsonString())
        } catch (e: Throwable) { promise.reject("visual_tree_delete", e) }
    }

    /* -------------------------------- tools -------------------------------- */

    private val packageRegex = Regex("^[a-zA-Z][a-zA-Z0-9_]*(\\.[a-zA-Z0-9_]+)+$")

    @ReactMethod
    fun openApp(packageName: String, uri: String?, promise: Promise) {
        val pkg = packageName.trim()
        if (!packageRegex.matches(pkg)) {
            reply(promise, invalid("open_app", "“$pkg” is not a valid Android package name."))
            return
        }
        if (!uri.isNullOrBlank() && !uri.startsWith("http") && !uri.contains("://")) {
            reply(promise, invalid("open_app", "The deep link must be an absolute URI."))
            return
        }
        submit(promise, AutomationAction.OpenApp(pkg, uri?.takeIf { it.isNotBlank() }))
    }

    @ReactMethod
    fun openUrl(url: String, packageName: String?, promise: Promise) {
        val u = url.trim()
        if (!u.contains("://") || u.length > 2000) {
            reply(promise, invalid("open_url", "The link must be an absolute URL like https://github.com."))
            return
        }
        val pkg = packageName?.trim()?.takeIf { it.isNotEmpty() }
        if (pkg != null && !packageRegex.matches(pkg)) {
            reply(promise, invalid("open_url", "“$pkg” is not a valid Android package name."))
            return
        }
        submit(promise, AutomationAction.OpenUrl(u, pkg))
    }

    @ReactMethod
    fun foregroundApp(promise: Promise) = submit(promise, AutomationAction.GetForegroundApp)

    @ReactMethod
    fun listInstalledApps(query: String?, promise: Promise) {
        val q = query?.trim()?.takeIf { it.isNotEmpty() }
        if (q != null && q.length > 60) {
            reply(promise, invalid("list_installed_apps", "That search text is too long."))
            return
        }
        submit(promise, AutomationAction.ListInstalledApps(q, 400))
    }

    @ReactMethod
    fun screenContent(limit: Double, promise: Promise) {
        val n = limit.toInt().coerceIn(4, 300)
        submit(promise, AutomationAction.GetScreenContent(n))
    }

    @ReactMethod
    fun screenText(promise: Promise) {
        submit(promise, AutomationAction.GetScreenText)
    }

    @ReactMethod
    fun findElement(text: String?, contentDescription: String?, promise: Promise) {
        val t = text?.trim()?.takeIf { it.isNotEmpty() }
        val d = contentDescription?.trim()?.takeIf { it.isNotEmpty() }
        if (t == null && d == null) {
            reply(promise, invalid("find_element", "Give a text or content_description to look for."))
            return
        }
        if ((t?.length ?: 0) > 200 || (d?.length ?: 0) > 200) {
            reply(promise, invalid("find_element", "That label is too long to be a real element."))
            return
        }
        submit(promise, AutomationAction.FindElement(t, d))
    }

    @ReactMethod
    fun clickableElements(limit: Double, promise: Promise) {
        val n = limit.toInt().coerceIn(1, 120)
        submit(promise, AutomationAction.GetClickableElements(n))
    }

    @ReactMethod
    fun tapElement(text: String?, contentDescription: String?, promise: Promise) {
        val t = text?.trim()?.takeIf { it.isNotEmpty() }
        val d = contentDescription?.trim()?.takeIf { it.isNotEmpty() }
        if (t == null && d == null) {
            reply(promise, invalid("tap_element", "Give a text or content_description to tap."))
            return
        }
        if ((t?.length ?: 0) > 200 || (d?.length ?: 0) > 200) {
            reply(promise, invalid("tap_element", "That label is too long to be a real element."))
            return
        }
        submit(promise, AutomationAction.TapElement(t, d))
    }

    /**
     * Keep tapping a harmless button (e.g. YouTube's "Skip ads") whenever it shows
     * up in [packageName], with no model involved. See AutoTapWatcher.
     */
    @ReactMethod
    fun watchAndTap(
        packageName: String?,
        labelsJson: String?,
        durationSec: Double,
        maxTaps: Double,
        promise: Promise,
    ) {
        if (!AmitAccessibilityService.isConnected()) {
            reply(
                promise,
                AutomationResult.failed(
                    "watch_and_tap",
                    "The accessibility service is not enabled. Turn on AmitAI in Settings → Accessibility.",
                    "permission_missing",
                ).toJsonString(),
            )
            return
        }
        val labels = ArrayList<String>()
        try {
            val arr = org.json.JSONArray(labelsJson ?: "[]")
            for (i in 0 until arr.length()) labels.add(arr.optString(i).trim())
        } catch (_: Exception) {
        }
        val chosen = labels.filter { it.isNotEmpty() }.ifEmpty { AutoTapWatcher.SKIP_AD_LABELS }
        val problem = AutoTapWatcher.validate(chosen)
        if (problem != null) {
            reply(promise, invalid("watch_and_tap", problem))
            return
        }
        val pkg = packageName?.trim()?.takeIf { it.isNotEmpty() }
        val millis = if (durationSec > 0) (durationSec * 1000).toLong() else AutoTapWatcher.DEFAULT_DURATION_MS
        val data = AutoTapWatcher.start(pkg, chosen, millis, if (maxTaps > 0) maxTaps.toInt() else 30)
        reply(
            promise,
            AutomationResult.success(
                "watch_and_tap",
                "Watching ${pkg ?: "every app"}; matching buttons will be tapped automatically.",
                data,
            ).toJsonString(),
        )
    }

    @ReactMethod
    fun stopWatch(promise: Promise) {
        val n = AutoTapWatcher.stop()
        reply(
            promise,
            AutomationResult.success(
                "stop_watch",
                if (n > 0) "Stopped $n watcher(s)." else "Nothing was being watched.",
                org.json.JSONObject().put("stopped", n),
            ).toJsonString(),
        )
    }

    @ReactMethod
    fun watchStatus(promise: Promise) {
        reply(
            promise,
            AutomationResult.success("watch_status", "Watcher status.", AutoTapWatcher.statusJson()).toJsonString(),
        )
    }

    @ReactMethod
    fun typeText(text: String, submit: Boolean, promise: Promise) {
        if (text.isEmpty()) {
            reply(promise, invalid("type_text", "There is no text to type."))
            return
        }
        if (text.length > 8000) {
            reply(
                promise,
                invalid("type_text", "Too much text for one field (${text.length} characters, limit 8000)."),
            )
            return
        }
        submit(promise, AutomationAction.TypeText(text, submit))
    }

    @ReactMethod
    fun scrollScreen(direction: String, promise: Promise) {
        val d = direction.trim().lowercase()
        val allowed = setOf("up", "down", "left", "right", "forward", "backward")
        if (d !in allowed) {
            reply(promise, invalid("scroll_screen", "Direction must be up, down, left or right."))
            return
        }
        submit(promise, AutomationAction.ScrollScreen(d))
    }

    @ReactMethod
    fun pressBack(promise: Promise) = submit(promise, AutomationAction.PressBack)

    @ReactMethod
    fun listInputFields(promise: Promise) = submit(promise, AutomationAction.ListInputFields)

    @ReactMethod
    fun fillFields(json: String, promise: Promise) {
        val entries = ArrayList<Pair<Int, String>>()
        try {
            val arr = org.json.JSONArray(json)
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val text = o.optString("text", "")
                if (text.isEmpty() || text.length > 8000) {
                    reply(promise, invalid("fill_fields", "Each field needs text of 1 to 8000 characters."))
                    return
                }
                entries.add(o.getInt("index") to text)
            }
        } catch (_: Exception) {
            reply(promise, invalid("fill_fields", "fields must be a list of {index, text}."))
            return
        }
        if (entries.isEmpty() || entries.size > 12) {
            reply(promise, invalid("fill_fields", "Give 1 to 12 fields per call."))
            return
        }
        submit(promise, AutomationAction.FillFields(entries))
    }

    /** Number the tappable elements on screen (see ScreenMarks). */
    @ReactMethod
    fun screenMarks(limit: Double, promise: Promise) {
        submit(promise, AutomationAction.GetScreenMarks(limit.toInt().coerceIn(1, 120)))
    }

    /** Tap element [index] of the last numbered list (re-found on the live screen first). */
    @ReactMethod
    fun tapIndex(index: Double, longPress: Boolean, promise: Promise) {
        val i = index.toInt()
        if (i < 1 || i > 500 || index != i.toDouble()) {
            reply(promise, invalid("tap_index", "index must be a whole number from the last get_screen_marks list."))
            return
        }
        submit(promise, AutomationAction.TapIndex(i, longPress))
    }

    /** Zero-AI playbooks (Module 4): record tap_index flows, replay them with no model call, repair one drifted step. */
    @ReactMethod
    fun playbookRecord(flow: String, start: Boolean, promise: Promise) {
        if (UiFingerprintPolicy.cleanFlowName(flow).isEmpty()) {
            reply(promise, invalid("playbook_record", "Give the flow a short name (letters and numbers)."))
            return
        }
        submit(promise, AutomationAction.PlaybookRecord(flow, start))
    }

    @ReactMethod
    fun playbookReplay(flow: String, fromStep: Double, promise: Promise) {
        if (UiFingerprintPolicy.cleanFlowName(flow).isEmpty()) {
            reply(promise, invalid("playbook_replay", "Give the flow name."))
            return
        }
        submit(promise, AutomationAction.PlaybookReplay(flow, fromStep.toInt().coerceIn(0, UiFingerprintPolicy.MAX_STEPS)))
    }

    @ReactMethod
    fun playbookHeal(flow: String, stepIndex: Double, markIndex: Double, promise: Promise) {
        val s = stepIndex.toInt()
        val m = markIndex.toInt()
        if (s < 0 || s >= UiFingerprintPolicy.MAX_STEPS || m < 0 || m > 500) {
            reply(promise, invalid("playbook_heal", "step_index or mark_index is out of range."))
            return
        }
        submit(promise, AutomationAction.PlaybookHeal(flow, s, m))
    }

    @ReactMethod
    fun playbookList(promise: Promise) = submit(promise, AutomationAction.PlaybookList)

    /**
     * Smart settle wait on or off. Off = the old waitForIdle everywhere (safe fallback).
     * Not persisted: the app sets it again on start.
     */
    @ReactMethod
    fun setSmartSettle(enabled: Boolean, promise: Promise) {
        AutomationState.smartSettle = enabled
        reply(promise, org.json.JSONObject().put("smart_settle", enabled).toString())
    }

    @ReactMethod
    fun tapAt(x: Double, y: Double, longPress: Boolean, promise: Promise) {
        if (x < 0 || y < 0 || x > 20_000 || y > 20_000) {
            reply(promise, invalid("tap_at", "x and y must be real screen pixels."))
            return
        }
        submit(promise, AutomationAction.TapAt(x.toInt(), y.toInt(), longPress))
    }

    @ReactMethod
    fun systemButton(which: String, promise: Promise) {
        val w = which.trim().lowercase()
        if (w !in setOf("home", "recents", "notifications", "quick_settings")) {
            reply(promise, invalid("system_button", "which must be home, recents, notifications or quick_settings."))
            return
        }
        submit(promise, AutomationAction.SystemButton(w))
    }

    @ReactMethod
    fun requestUserConfirmation(description: String, timeoutMs: Double, promise: Promise) {
        val d = description.trim()
        if (d.length < 4) {
            reply(
                promise,
                invalid(
                    "request_user_confirmation",
                    "Say what the user is approving, e.g. “send the message to Riya”.",
                ),
            )
            return
        }
        val timeout = if (timeoutMs <= 0) {
            AutomationManager.CONFIRM_TIMEOUT_DEFAULT
        } else {
            timeoutMs.toLong()
        }
        submit(promise, AutomationAction.RequestConfirmation(d.take(240), timeout))
    }

    /* --------------------------- Skydive: eyes + pen ------------------------- */

    /**
     * One JPEG frame of the screen (see ScreenVision). Resolves a JSON string:
     * { ok, error_code, message, data:{ base64, width, height, screen_width,
     * screen_height, hash, unchanged } }. Never rejects.
     */
    @ReactMethod
    fun captureScreen(maxEdge: Double, quality: Double, lastHash: String?, promise: Promise) {
        try {
            ScreenVision.capture(
                AmitAccessibilityService.current(),
                ctx.packageName,
                maxEdge.toInt(),
                quality.toInt(),
                lastHash?.takeIf { it.isNotBlank() },
            ) { json -> reply(promise, json) }
        } catch (e: Throwable) {
            promise.resolve(
                org.json.JSONObject()
                    .put("ok", false)
                    .put("error_code", "native_error")
                    .put("message", e.message ?: e.javaClass.simpleName)
                    .put("data", org.json.JSONObject())
                    .toString(),
            )
        }
    }

    /**
     * Like captureScreen, but the tappable elements are numbered on the picture
     * (outlined boxes + tags) and data.marks carries the same list. Resolves the
     * same JSON envelope; never rejects.
     */
    @ReactMethod
    fun captureMarkedScreen(maxEdge: Double, quality: Double, promise: Promise) {
        try {
            ScreenVision.capture(
                AmitAccessibilityService.current(),
                ctx.packageName,
                maxEdge.toInt(),
                quality.toInt(),
                null,
                marked = true,
            ) { json -> reply(promise, json) }
        } catch (e: Throwable) {
            promise.resolve(
                org.json.JSONObject()
                    .put("ok", false)
                    .put("error_code", "native_error")
                    .put("message", e.message ?: e.javaClass.simpleName)
                    .put("data", org.json.JSONObject())
                    .toString(),
            )
        }
    }

    /** Whether frames can be taken at all, and why not. */
    @ReactMethod
    fun screenVisionInfo(promise: Promise) {
        try {
            val svc = AmitAccessibilityService.current()
            val map = Arguments.createMap()
            map.putBoolean("supported", ScreenVision.supported())
            map.putBoolean("connected", svc != null)
            map.putBoolean("capability", ScreenVision.canTakeScreenshot(svc))
            map.putBoolean("action_mode", AutomationState.actionMode)
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("screen_vision_info", e)
        }
    }

    /** Draw boxes / pointers / labels over every app. `json` = [{l,t,r,b,label?,kind?}]. */
    @ReactMethod
    fun annotate(json: String, durationMs: Double, promise: Promise) {
        try {
            val marks = AnnotationOverlay.parse(json)
            if (marks.isEmpty()) {
                reply(promise, invalid("annotate_screen", "Give at least one box with l, t, r, b in screen pixels."))
                return
            }
            val svc = AmitAccessibilityService.current()
            if (svc == null) {
                reply(
                    promise,
                    AutomationResult.blocked(
                        "annotate_screen",
                        "Android accessibility is not connected, so nothing can be drawn.",
                        "permission_missing",
                    ).toJsonString(),
                )
                return
            }
            AnnotationOverlay.show(svc, marks, durationMs.toLong())
            reply(
                promise,
                AutomationResult.success(
                    "annotate_screen",
                    "Drawn on screen.",
                    org.json.JSONObject().put("marks", marks.size),
                ).toJsonString(),
            )
        } catch (e: Throwable) {
            reply(promise, invalid("annotate_screen", "annotations must be a JSON list of boxes."))
        }
    }

    @ReactMethod
    fun clearAnnotations(promise: Promise) {
        try {
            AnnotationOverlay.clear()
            reply(promise, AutomationResult.success("clear_annotations", "Cleared.", org.json.JSONObject()).toJsonString())
        } catch (e: Throwable) {
            promise.reject("clear_annotations", e)
        }
    }

    /* ------------------------------ permissions ----------------------------- */

    @ReactMethod
    fun openAccessibilitySettings(promise: Promise) {
        try {
            val i = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
            promise.resolve(true)
        } catch (e: Throwable) {
            // Some OEMs hide the top-level screen; fall back to app details.
            try {
                val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                i.data = Uri.parse("package:${ctx.packageName}")
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                ctx.startActivity(i)
                promise.resolve(true)
            } catch (e2: Throwable) {
                promise.reject("accessibility_settings", e2)
            }
        }
    }

    @ReactMethod
    fun openNotificationSettings(promise: Promise) {
        try {
            val i = if (Build.VERSION.SDK_INT >= 26) {
                Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
            }
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
            promise.resolve(true)
        } catch (e: Throwable) {
            promise.reject("notification_settings", e)
        }
    }

    /** Used by the Settings UI to show "enabled but not bound" honestly. */
    @ReactMethod
    fun permission(promise: Promise) {
        try {
            val map = Arguments.createMap()
            map.putBoolean("enabled", AutomationManager.permissionEnabled(ctx))
            map.putBoolean("connected", AmitAccessibilityService.isConnected())
            map.putBoolean("action_mode", AutomationState.actionMode)
            map.putBoolean("notifications", notificationsAllowed())
            promise.resolve(map)
        } catch (e: Throwable) {
            promise.reject("permission", e)
        }
    }

    /** Small helper for the JS status strip: no tree read, no IPC. */
    @ReactMethod
    fun stateJson(promise: Promise) {
        try {
            promise.resolve(AutomationState.stateJson().put("permission_enabled", AutomationManager.permissionEnabled(ctx)).toString())
        } catch (e: Throwable) {
            promise.reject("state", e)
        }
    }

    companion object {
        fun contextOf(ctx: Context): Context = ctx.applicationContext
    }
}
