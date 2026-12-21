package com.amit.ai.automation

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The automation engine: intents first, accessibility tree second, gestures last.
 *
 * Execution model
 * ---------------
 * All actions run on ONE worker thread. That is deliberate: an agent that asks
 * for a tap and a scroll in the same millisecond must not race the UI, and the
 * observe → act → verify loop only makes sense if actions are serialized.
 * The React Native module never blocks its own thread — it submits here and
 * resolves the promise from the worker.
 *
 * Every action follows the same shape:
 *
 *   1. preflight      — Action Mode on? service bound? session budget left?
 *   2. read           — capture the screen (structured, no pixels)
 *   3. policy         — sensitive screen? destructive tap needing a yes?
 *   4. act            — intent / node action / gesture
 *   5. wait for idle  — up to ~2.6 s for the app to settle
 *   6. verify         — compare the screen fingerprint before/after
 *   7. record         — history + counters + event to JS
 *
 * If step 6 shows the screen did not change, the result is `failed`, never
 * `success`. If the same miss happens three times in a row the session is
 * blocked: the model must re-read the screen or ask the user instead of
 * tapping blindly.
 */
object AutomationManager {

    private const val TAG = "AmitAutomation"

    const val TIMEOUT_OPEN_APP = 15_000L
    const val TIMEOUT_ACTION = 12_000L
    const val TIMEOUT_READ = 8_000L
    const val CONFIRM_TIMEOUT_DEFAULT = 90_000L
    private const val CONFIRM_TIMEOUT_MIN = 10_000L
    private const val CONFIRM_TIMEOUT_MAX = 180_000L

    private val worker = Executors.newSingleThreadExecutor { r ->
        Thread(r, "amit-automation").apply {
            isDaemon = true
            priority = Thread.NORM_PRIORITY
        }
    }

    /** Safety checks run off the event thread: reading a tree is IPC work. */
    private val safety = Executors.newSingleThreadExecutor { r ->
        Thread(r, "amit-automation-safety").apply { isDaemon = true }
    }

    @Volatile private var cancelRequested = false
    @Volatile private var lastActionAt = 0L

    private val confirmLock = Object()
    private var confirmAnswer: Boolean? = null
    private var confirmId: String? = null

    /** Thrown when the user hits stop while an action is waiting. */
    private class Stopped : Exception()

    /* ------------------------------- plumbing ------------------------------ */

    /** Queue an action; the JSON result is handed back on the worker thread. */
    fun submit(ctx: Context, action: AutomationAction, reply: (String) -> Unit) {
        worker.execute {
            val result = try {
                run(ctx, action)
            } catch (_: Stopped) {
                AutomationResult.cancelled(action.name, "Stopped by the user before the action finished.")
            } catch (t: Throwable) {
                Log.e(TAG, "action ${action.name} failed", t)
                AutomationResult.failed(
                    action.name,
                    "Native failure: ${t.javaClass.simpleName}: ${t.message ?: "no detail"}",
                    "native_error",
                )
            }
            try {
                reply(result.toJsonString())
            } catch (_: Throwable) {
            }
        }
    }

    private fun run(ctx: Context, action: AutomationAction): AutomationResult {
        val started = System.currentTimeMillis()

        // These three must work even without the accessibility service, so the
        // agent can always ask "why not" and the UI can always stop.
        when (action) {
            is AutomationAction.GetStatus -> return statusResult(ctx, started)
            is AutomationAction.Stop -> return stop(ctx, "Stopped by the agent")
            is AutomationAction.RequestConfirmation -> return requestConfirmation(ctx, action, started)
            else -> {}
        }

        if (cancelRequested) {
            return AutomationResult.cancelled(
                action.name,
                "This Action Mode session was stopped. Ask the user before doing anything else.",
            )
        }
        if (!AutomationState.actionMode) {
            return AutomationResult.blocked(
                action.name,
                "Action Mode is off. Turn it on in प्रथम › Action Mode before trying to control the phone.",
                "action_mode_off",
            )
        }
        val service = AmitAccessibilityService.current()
            ?: return AutomationResult.blocked(
                action.name,
                "प्रथम's accessibility service is not running. Enable it in Android Settings › " +
                    "Accessibility › प्रथम. Until then no app can be read or tapped.",
                "permission_missing",
            )

        if (!AutomationState.sessionActive) startSession(ctx)

        AutomationState.status = AutomationState.STATUS_RUNNING
        AutomationState.currentAction = describeAction(action)
        AutomationState.emitState()

        if (needsExternalScreen(action)) {
            ensureExternalApp(ctx, service, action, started)?.let { return finish(ctx, it) }
        }

        val result = when (action) {
            is AutomationAction.OpenApp -> openApp(ctx, service, action, started)
            is AutomationAction.OpenUrl -> openUrl(ctx, service, action, started)
            is AutomationAction.GetForegroundApp -> foregroundResult(ctx, service, started)
            is AutomationAction.ListInstalledApps -> installedApps(ctx, action, started)
            is AutomationAction.GetScreenContent -> screenContent(ctx, service, action, started)
            is AutomationAction.GetScreenText -> screenText(ctx, service, started)
            is AutomationAction.FindElement -> findElement(ctx, service, action, started)
            is AutomationAction.GetClickableElements -> clickableResult(ctx, service, action, started)
            is AutomationAction.TapElement -> tapElement(ctx, service, action, started)
            is AutomationAction.SkipAd -> skipAd(ctx, service, action, started)
            is AutomationAction.TypeText -> typeText(ctx, service, action, started)
            is AutomationAction.ScrollScreen -> scrollScreen(ctx, service, action, started)
            is AutomationAction.PressBack -> pressBack(ctx, service, started)
            is AutomationAction.ListInputFields -> listInputFields(ctx, service, started)
            is AutomationAction.FillFields -> fillFields(ctx, service, action, started)
            is AutomationAction.TapAt -> tapAt(ctx, service, action, started)
            is AutomationAction.GetScreenMarks -> screenMarks(ctx, service, action, started)
            is AutomationAction.TapIndex -> tapIndex(ctx, service, action, started)
            is AutomationAction.SystemButton -> systemButton(ctx, service, action, started)
            is AutomationAction.PlaybookRecord -> playbookRecord(ctx, action, started)
            is AutomationAction.PlaybookReplay -> playbookReplay(ctx, service, action, started)
            is AutomationAction.PlaybookHeal -> playbookHeal(ctx, service, action, started)
            is AutomationAction.PlaybookList -> playbookList(ctx, started)
            // Handled before the preflight above.
            else -> AutomationResult.failed(action.name, "Unsupported action", "unsupported_action")
        }

        return finish(ctx, result)
    }

    /** Bookkeeping every real action shares: history, counters, budget, event. */
    private fun finish(ctx: Context, result: AutomationResult): AutomationResult {
        if (AutomationState.sessionActive) {
            AutomationState.steps++
            lastActionAt = System.currentTimeMillis()
        }
        AutomationState.record(result)
        AutomationState.persistHistory(ctx)
        AutomationEvents.action(result)

        if (AutomationState.sessionActive) {
            if (AutomationState.consecutiveFailures >= AutomationState.MAX_CONSECUTIVE_FAILURES) {
                blockSession(
                    ctx,
                    "Three actions in a row did not change the screen as expected. Automation paused — " +
                        "read the screen again or ask the user.",
                )
            } else if (AutomationState.steps >= AutomationState.MAX_STEPS) {
                blockSession(
                    ctx,
                    "Step budget for this session is used up (${AutomationState.MAX_STEPS} actions). " +
                        "Ask the user to continue.",
                )
            } else {
                AutomationState.status = AutomationState.STATUS_IDLE
                AutomationState.emitState()
            }
        }
        return result
    }

    private fun startSession(ctx: Context) {
        AutomationState.beginSession()
        cancelRequested = false
        lastActionAt = System.currentTimeMillis()
        AutomationService.start(ctx)
        AutomationState.emitState()
    }

    fun beginSession(ctx: Context) {
        startSession(ctx)
    }

    fun endSession(ctx: Context) {
        if (AutomationState.sessionActive) {
            AutomationState.endSession()
            AutomationState.persistHistory(ctx)
        }
        AutomationService.stop(ctx)
    }

    /**
     * Emergency stop. Called from the UI, the notification and the tool — it
     * must never wait behind the action it is trying to cancel, so it does not
     * go through the worker queue.
     */
    fun stop(ctx: Context, reason: String): AutomationResult {
        val result = stopNow(ctx, reason)
        AutomationState.record(result, count = false)
        AutomationState.persistHistory(ctx)
        AutomationEvents.action(result)
        return result
    }

    private fun stopNow(ctx: Context, reason: String): AutomationResult {
        cancelRequested = true
        recFlow = null
        recSteps.clear()
        answerConfirmationInternal(null)
        AutomationState.sessionActive = false
        AutomationState.status = AutomationState.STATUS_STOPPED
        AutomationState.currentAction = ""
        AutomationState.blockedReason = reason
        AutomationState.emitState()
        AutomationService.stop(ctx)
        return AutomationResult.success(
            "stop_automation",
            "Automation stopped. No further taps will be sent until the user starts it again.",
            JSONObject().put("stopped", true).put("reason", reason),
            durationMs = 0,
        )
    }

    /** Milliseconds since the last action, or -1 when nothing has run yet. */
    fun idleMs(): Long = if (lastActionAt == 0L) -1 else System.currentTimeMillis() - lastActionAt

    fun clearStop(ctx: Context) {        cancelRequested = false
        AutomationState.resetStop()
        AutomationState.persistHistory(ctx)
        AutomationState.emitState()
    }

    /* -------------------------------- status ------------------------------- */

    fun permissionEnabled(ctx: Context): Boolean {
        return try {
            val flat = Settings.Secure.getString(
                ctx.contentResolver,
                Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES,
            ) ?: return false
            val enabled = Settings.Secure.getInt(
                ctx.contentResolver,
                Settings.Secure.ACCESSIBILITY_ENABLED,
                0,
            ) == 1
            if (!enabled) return false
            val wanted = "${ctx.packageName}/${AmitAccessibilityService::class.java.name}"
            flat.split(':').any { it.equals(wanted, ignoreCase = true) }
        } catch (_: Throwable) {
            false
        }
    }

    private fun statusResult(ctx: Context, started: Long): AutomationResult {
        val data = AutomationState.stateJson().apply {
            put("permission_enabled", permissionEnabled(ctx))
            put("service_connected", AmitAccessibilityService.isConnected())
            put("idle_ms", if (lastActionAt == 0L) -1 else System.currentTimeMillis() - lastActionAt)
            val h = AutomationState.historyJson()
            val recent = JSONArray()
            for (i in 0 until minOf(10, h.length())) recent.put(h.getJSONObject(i))
            put("history", recent)
            put(
                "hint",
                when {
                    !permissionEnabled(ctx) ->
                        "Accessibility is off. Open Android Settings › Accessibility › प्रथम and enable it."
                    !AmitAccessibilityService.isConnected() ->
                        "Accessibility is enabled but the service is not bound yet. Reopen the setting once."
                    !AutomationState.actionMode -> "Action Mode is off in प्रथम."
                    else -> "Ready."
                },
            )
        }
        return AutomationResult.success(
            "get_automation_status",
            "Automation status read.",
            data,
            durationMs = System.currentTimeMillis() - started,
        )
    }

    /* ------------------------------ confirmation ---------------------------- */

    private fun requestConfirmation(
        ctx: Context,
        action: AutomationAction.RequestConfirmation,
        started: Long,
    ): AutomationResult {
        if (!AutomationState.actionMode) {
            return AutomationResult.blocked(
                action.name,
                "Action Mode is off, so there is nothing to confirm.",
                "action_mode_off",
            )
        }
        val description = action.description.trim()
        if (description.isEmpty()) {
            return AutomationResult.failed(
                action.name,
                "A confirmation needs a description of the action.",
                "invalid_argument",
            )
        }
        val timeout = action.timeoutMs.coerceIn(CONFIRM_TIMEOUT_MIN, CONFIRM_TIMEOUT_MAX)
        val id = "cf_" + UUID.randomUUID().toString().take(8)

        synchronized(confirmLock) {
            confirmAnswer = null
            confirmId = id
        }
        AutomationState.pendingConfirmId = id
        AutomationState.pendingConfirmText = description
        AutomationState.status = AutomationState.STATUS_AWAITING_CONFIRMATION
        AutomationState.emitState()
        AutomationEvents.confirm(id, description, timeout)

        val deadline = System.currentTimeMillis() + timeout
        var answer: Boolean? = null
        synchronized(confirmLock) {
            while (confirmAnswer == null && !cancelRequested) {
                val left = deadline - System.currentTimeMillis()
                if (left <= 0) break
                try {
                    confirmLock.wait(minOf(left, 250L))
                } catch (_: InterruptedException) {
                    break
                }
            }
            answer = confirmAnswer
            confirmAnswer = null
            confirmId = null
        }
        AutomationState.pendingConfirmId = null
        AutomationState.pendingConfirmText = ""
        AutomationState.status = AutomationState.STATUS_IDLE
        AutomationState.emitState()

        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject().put("approved", answer == true).put("id", id)
        return when {
            answer == true -> {
                AutomationPolicy.grantConfirmation()
                AutomationResult.success(
                    action.name,
                    "The user approved: $description",
                    data,
                    durationMs = elapsed,
                )
            }
            answer == false -> AutomationResult.failed(
                action.name,
                "The user declined: $description. Do not perform that action; ask what they want instead.",
                "user_denied",
                data,
                elapsed,
            )
            cancelRequested -> AutomationResult.cancelled(
                action.name,
                "The session was stopped while waiting for the user.",
                elapsed,
            )
            else -> AutomationResult.timeout(
                action.name,
                "The user did not answer within ${timeout / 1000} s. Do not assume approval.",
                "confirmation_timeout",
                data,
                elapsed,
            )
        }
    }

    /** Called by the UI and by the tool's own cancel path. */
    fun answerConfirmation(id: String, approved: Boolean): Boolean {
        synchronized(confirmLock) {
            if (confirmId == null || confirmId != id) return false
            confirmAnswer = approved
            confirmLock.notifyAll()
            return true
        }
    }

    private fun answerConfirmationInternal(approved: Boolean?) {
        synchronized(confirmLock) {
            if (confirmId == null) return
            confirmAnswer = approved
            confirmLock.notifyAll()
        }
    }

    /* -------------------------------- actions ------------------------------ */

    private fun openApp(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.OpenApp,
        started: Long,
    ): AutomationResult {
        val pkg = action.packageName.trim()
        val pm = ctx.packageManager
        val label = appLabel(ctx, pkg)

        val launch = pm.getLaunchIntentForPackage(pkg)
        if (launch == null) {
            return AutomationResult.failed(
                action.name,
                "“$pkg” is not installed (or has no launcher activity). Use list_installed_apps to see " +
                    "what is actually on this phone.",
                "app_not_installed",
                JSONObject().put("package", pkg),
                System.currentTimeMillis() - started,
            )
        }

        var mode = "launcher_intent"
        var usedUri = ""
        var launched = false
        if (!action.uri.isNullOrBlank()) {
            val deep = Intent(Intent.ACTION_VIEW, Uri.parse(action.uri))
                .setPackage(pkg)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (startFromService(ctx, service, deep)) {
                launched = true
                mode = "deep_link"
                usedUri = action.uri
            }
            // else: the app does not handle that link — fall through to its launcher.
        }
        if (!launched) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            val startError = startFromServiceError(ctx, service, launch)
            if (startError != null) {
                return AutomationResult.failed(
                    action.name,
                    "Android refused to start $pkg: $startError",
                    "launch_failed",
                    JSONObject().put("package", pkg),
                    System.currentTimeMillis() - started,
                )
            }
        }

        val opened = waitForPackage(service, pkg, TIMEOUT_OPEN_APP)
        val elapsed = System.currentTimeMillis() - started
        if (!opened) {
            val seen = foregroundPackage(service)
            return AutomationResult.timeout(
                action.name,
                "Asked Android to open $label, but the foreground app is still " +
                    "“${seen.ifBlank { "unknown" }}” after ${TIMEOUT_OPEN_APP / 1000} s. " +
                    "It may be showing a splash, a login screen, or it may be blocked by the system.",
                "app_did_not_open",
                JSONObject()
                    .put("package", pkg)
                    .put("app", label)
                    .put("foreground", seen),
                elapsed,
            )
        }

        waitForIdle(service, 120, 700)
        val tree = readTree(service)
        val snapshot = tree?.let { snapshot(ctx, it) }
        val data = JSONObject()
            .put("package", pkg)
            .put("app", label)
            .put("mode", mode)
            .put("uri", usedUri)
            .put("readable", tree != null)
            .put("screen", snapshot?.toJson() ?: JSONObject.NULL)
        return AutomationResult.success(
            action.name,
            "$label is in the foreground." + if (tree == null) " The window is not readable (secure screen?), so read nothing from it." else "",
            data,
            changed = true,
            durationMs = elapsed,
        )
    }

    /**
     * Start an activity from the accessibility service. Android blocks a plain
     * background app from starting activities (this is why "open GitHub" worked
     * only while AmitAI was on screen); a bound accessibility service is allowed.
     * Falls back to the app context. Returns null on success, else the error.
     */
    private fun startFromServiceError(ctx: Context, service: AmitAccessibilityService, intent: Intent): String? {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        var error: Throwable? = null
        try {
            service.startActivity(intent)
            return null
        } catch (t: Throwable) {
            error = t
        }
        try {
            ctx.startActivity(intent)
            return null
        } catch (t: Throwable) {
            error = t
        }
        return error?.let { it.message ?: it.javaClass.simpleName } ?: "unknown error"
    }

    private fun startFromService(ctx: Context, service: AmitAccessibilityService, intent: Intent): Boolean =
        startFromServiceError(ctx, service, intent) == null

    /**
     * Fast "open this link". One intent, then wait only until some other window is
     * in front (usually 100-400 ms). No tree read, no settling: the model gets its
     * answer immediately and can speak while the page loads.
     */
    private fun openUrl(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.OpenUrl,
        started: Long,
    ): AutomationResult {
        val uri = try {
            Uri.parse(action.url)
        } catch (_: Throwable) {
            return AutomationResult.failed(action.name, "That link could not be read.", "invalid_argument")
        }
        val before = foregroundPackage(service)
        val intent = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
        if (!action.packageName.isNullOrBlank()) intent.setPackage(action.packageName)

        var error = startFromServiceError(ctx, service, intent)
        if (error != null && !action.packageName.isNullOrBlank()) {
            // The named app cannot show this link: let Android pick any handler.
            val any = Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE)
            error = startFromServiceError(ctx, service, any)
        }
        if (error != null) {
            return AutomationResult.failed(
                action.name,
                "Android could not open ${action.url}: $error",
                "launch_failed",
                JSONObject().put("url", action.url),
                System.currentTimeMillis() - started,
            )
        }

        // Verify that a window really came to the front (any app other than where we were,
        // or the same browser showing a new page) so "opened" is never claimed blindly.
        val deadline = System.currentTimeMillis() + 2_500
        var seen = before
        var moved = false
        val eventsBefore = AutomationState.contentVersion
        while (System.currentTimeMillis() < deadline) {
            if (cancelRequested) throw Stopped()
            seen = foregroundPackage(service)
            val ownApp = seen == ctx.packageName
            if ((seen.isNotBlank() && seen != before && !ownApp) ||
                (!ownApp && AutomationState.contentVersion != eventsBefore)
            ) {
                moved = true
                break
            }
            settle(40)
        }
        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject()
            .put("url", action.url)
            .put("foreground", seen)
            .put("verified", moved)
        if (!moved) {
            return AutomationResult.timeout(
                action.name,
                "The link was sent to Android, but no other app came to the front within " +
                    "${(System.currentTimeMillis() - started) / 1000.0} s (still “${seen.ifBlank { "unknown" }}”). " +
                    "Do not say it is open. Try open_app with a browser package and this link as uri.",
                "app_did_not_open",
                data,
                elapsed,
            )
        }
        return AutomationResult.success(
            action.name,
            "Opened ${action.url} (now in front: $seen). The page may still be loading.",
            data,
            changed = true,
            durationMs = elapsed,
        )
    }

    private fun foregroundResult(
        ctx: Context,
        service: AmitAccessibilityService,
        started: Long,
    ): AutomationResult {
        val pkg = foregroundPackage(service)
        val tree = readTree(service)
        val readable = tree != null
        val label = if (pkg.isBlank()) "" else appLabel(ctx, pkg)
        val texts = tree?.nodes?.map { it.label }?.filter { it.isNotBlank() }?.take(80) ?: emptyList()
        val sensitive = AutomationPolicy.screenSensitivity(
            tree?.packageName ?: pkg,
            texts,
            tree?.hasPassword ?: false,
        )
        val data = JSONObject()
            .put("package", pkg)
            .put("app", label.ifBlank { pkg })
            .put("readable", readable)
            .put("window_title", tree?.windowTitle ?: "")
            .put("sensitive", sensitive ?: JSONObject.NULL)
            .put("last_event_ms", AutomationState.lastEventAt)
        return AutomationResult.success(
            "get_foreground_app",
            if (pkg.isBlank()) "No foreground app could be determined."
            else "The foreground app is ${label.ifBlank { pkg }}.",
            data,
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun installedApps(
        ctx: Context,
        action: AutomationAction.ListInstalledApps,
        started: Long,
    ): AutomationResult {
        val pm = ctx.packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val infos = try {
            if (Build.VERSION.SDK_INT >= 33) {
                pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.queryIntentActivities(intent, 0)
            }
        } catch (t: Throwable) {
            return AutomationResult.failed(
                action.name,
                "Android blocked the app list query: ${t.message ?: t.javaClass.simpleName}",
                "list_failed",
            )
        }
        val needle = action.query?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }
        val apps = LinkedHashMap<String, JSONObject>()
        for (info in infos) {
            val activity = info.activityInfo ?: continue
            val pkg = activity.packageName ?: continue
            if (apps.containsKey(pkg)) continue
            val label = activity.applicationInfo?.loadLabel(pm)?.toString() ?: pkg
            if (needle != null && !label.lowercase(Locale.ROOT).contains(needle) &&
                !pkg.lowercase(Locale.ROOT).contains(needle)
            ) continue
            apps[pkg] = JSONObject()
                .put("package", pkg)
                .put("app", label)
                .put("self", pkg == ctx.packageName)
            if (apps.size >= action.limit) break
        }
        val arr = JSONArray()
        apps.values.sortedBy { it.optString("app").lowercase(Locale.ROOT) }.forEach { arr.put(it) }
        return AutomationResult.success(
            action.name,
            "${arr.length()} launchable app${if (arr.length() == 1) "" else "s"} found.",
            JSONObject().put("apps", arr).put("count", arr.length())
                .put("truncated", arr.length() >= action.limit),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun screenContent(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.GetScreenContent,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service)
            ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }

        val elements = JSONArray()
        AccessibilityNodeHelper.appendTexts(tree.nodes, elements)
        val interactive = JSONArray()
        tree.nodes.filter { it.clickable || it.editable || it.scrollable }
            .sortedWith(compareBy({ it.bounds.top }, { it.bounds.left }))
            .take(action.limit)
            .forEach { interactive.put(it.toJson()) }

        val data = JSONObject()
            .put("package", tree.packageName)
            .put("app", snap.appLabel)
            .put("window_title", tree.windowTitle)
            .put("digest", tree.digest)
            .put("node_count", tree.nodeCount)
            .put("visible_nodes", tree.nodes.size)
            .put("clickable_count", snap.clickableCount)
            .put("editable_count", snap.editableCount)
            .put("elements", elements)
            .put("interactive", interactive)

        return AutomationResult.success(
            action.name,
            "Read ${tree.nodes.size} visible elements from ${snap.appLabel.ifBlank { tree.packageName }}. " +
                "Act on one of them by text or content description; do not guess coordinates.",
            data,
            durationMs = System.currentTimeMillis() - started,
        )
    }

    /**
     * Full-length text of the ChatGPT app for Talk AI reply capture. The normal
     * screen reader clips every label to 100 characters and redacts digits, so a
     * long answer or a code block would come back cut off. This path is limited to
     * the ChatGPT package, skips editable/password nodes, and still honours the
     * sensitive-screen check.
     */
    private fun screenText(
        ctx: Context,
        service: AmitAccessibilityService,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service) ?: return unreadable("get_screen_text", started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked("get_screen_text", it, started) }
        if (tree.packageName != "com.openai.chatgpt") {
            return AutomationResult.blocked(
                "get_screen_text",
                "Full-text capture is only allowed for the ChatGPT app (foreground is “${tree.packageName}”).",
                "package_not_allowed",
                JSONObject().put("package", tree.packageName),
                System.currentTimeMillis() - started,
            )
        }
        val (pkg, lines) = AccessibilityNodeHelper.readFullText(service)
            ?: return unreadable("get_screen_text", started)
        val arr = JSONArray()
        for (line in lines) {
            arr.put(
                JSONObject()
                    .put("text", line.text)
                    .put("clickable", line.clickable)
                    .put("t", line.bounds.top)
                    .put("b", line.bounds.bottom)
                    .put("l", line.bounds.left),
            )
        }
        return AutomationResult.success(
            "get_screen_text",
            "Read ${lines.size} full text lines from ChatGPT.",
            JSONObject().put("package", pkg).put("lines", arr).put("digest", tree.digest),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun findElement(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.FindElement,
        started: Long,
    ): AutomationResult {
        val text = action.text?.trim().orEmpty()
        val desc = action.contentDescription?.trim().orEmpty()
        if (text.isEmpty() && desc.isEmpty()) {
            return AutomationResult.failed(
                action.name,
                "Give a text or content_description to look for.",
                "invalid_argument",
            )
        }
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }

        val matches = matchNodes(tree, text, desc, 8)
        val elapsed = System.currentTimeMillis() - started
        if (matches.isEmpty()) {
            val nearby = JSONArray()
            AccessibilityNodeHelper.clickables(tree, 12).forEach {
                if (it.label.isNotBlank()) nearby.put(it.label)
            }
            return AutomationResult.failed(
                action.name,
                "Nothing on this screen matched “${text.ifEmpty { desc }}”. " +
                    "Do NOT tap blindly — read the screen again or use one of the visible labels.",
                "element_not_found",
                JSONObject()
                    .put("query", text.ifEmpty { desc })
                    .put("package", tree.packageName)
                    .put("digest", tree.digest)
                    .put("nearby_clickables", nearby),
                elapsed,
            )
        }
        val arr = JSONArray()
        matches.forEach { arr.put(it.toJson()) }
        val first = matches.first()
        val resultData = JSONObject()
            .put("package", tree.packageName)
            .put("digest", tree.digest)
            .put("matches", arr)
            .put("tap_with", JSONObject()
                .put("text", first.label)
                .put("content_description", first.description))
        VerifiedVisualMemory.lookup(ctx, tree.packageName, first.label)?.let {
            resultData.put("verified_visual_memory_hint", it)
        }
        return AutomationResult.success(
            action.name,
            "${matches.size} element${if (matches.size == 1) "" else "s"} matched.",
            resultData,
            durationMs = elapsed,
        )
    }

    private fun clickableResult(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.GetClickableElements,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        val items = AccessibilityNodeHelper.clickables(tree, action.limit)
        val arr = JSONArray()
        items.forEachIndexed { i, n ->
            val item = n.toJson().put("index", i + 1)
            VerifiedVisualMemory.lookup(ctx, tree.packageName, n.label)?.let {
                item.put("verified_visual_memory_hint", it)
            }
            arr.put(item)
        }
        return AutomationResult.success(
            action.name,
            "${items.size} clickable element${if (items.size == 1) "" else "s"} on screen.",
            JSONObject()
                .put("package", tree.packageName)
                .put("digest", tree.digest)
                .put("elements", arr),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun skipAd(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.SkipAd,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        if (!VerifiedVisualMemory.hasAdContextMarkers(tree.nodes)) {
            return AutomationResult.failed(
                action.name,
                "No independent advertisement context is visible. I will not guess, tap a generic Skip, or press Back.",
                "ad_context_not_verified",
                JSONObject().put("package", tree.packageName).put("digest", tree.digest),
                System.currentTimeMillis() - started,
            )
        }
        val targets = tree.nodes.filter { node ->
            node.visible && !node.password && node.enabled &&
                VerifiedLearningPolicy.isSkipAdLabel(node.label)
        }.distinctBy { node ->
            "${node.label}|${node.bounds.left}|${node.bounds.top}|${node.bounds.right}|${node.bounds.bottom}"
        }
        if (targets.size != 1) {
            return AutomationResult.failed(
                action.name,
                if (targets.isEmpty()) "Advertisement detected, but no enabled Skip Ad control is visible. I will not use Back."
                else "More than one Skip-like control is visible. I will not guess which one dismisses the ad.",
                if (targets.isEmpty()) "skip_ad_target_not_found" else "skip_ad_target_not_unique",
                JSONObject().put("candidate_count", targets.size),
                System.currentTimeMillis() - started,
            )
        }
        val target = targets.single()
        // tapElement re-reads the live tree, enforces an exact unique match, and
        // independently verifies the post-action ad-dismissal before success.
        return tapElement(
            ctx,
            service,
            AutomationAction.TapElement(
                target.text.ifBlank { null },
                target.description.ifBlank { null },
            ),
            started,
        ).copy(action = action.name)
    }

    private fun tapElement(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.TapElement,
        started: Long,
    ): AutomationResult {
        val text = action.text?.trim().orEmpty()
        val desc = action.contentDescription?.trim().orEmpty()
        if (text.isEmpty() && desc.isEmpty()) {
            return AutomationResult.failed(
                action.name,
                "Give a text or content_description of the element to tap.",
                "invalid_argument",
            )
        }
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        val before = tree.digest

        // Refuse a fuzzy tap. "Search" must not silently become "Voice search":
        // a match that is not exact, not a prefix, and not the only candidate is
        // ambiguous, and guessing is how an agent taps the wrong thing.
        val candidates = matchNodes(tree, text, desc, 8)
        val tq = AccessibilityNodeHelper.norm(text)
        val dq = AccessibilityNodeHelper.norm(desc)
        val skipRequest = VerifiedLearningPolicy.isSkipAdLabel(text.ifEmpty { desc })
        val exactSkipCandidates = if (skipRequest) candidates.filter { candidate ->
            (tq.isNotEmpty() && AccessibilityNodeHelper.norm(candidate.text) == tq) ||
                (dq.isNotEmpty() && AccessibilityNodeHelper.norm(candidate.description) == dq)
        } else emptyList()
        val top = if (skipRequest) exactSkipCandidates.singleOrNull() else candidates.firstOrNull()
        if (skipRequest && exactSkipCandidates.size != 1) {
            return AutomationResult.failed(
                action.name,
                "The Skip target is not uniquely identifiable by its exact visible label. I will not tap a similar control.",
                "skip_target_not_unique",
                JSONObject().put("candidate_count", exactSkipCandidates.size),
                System.currentTimeMillis() - started,
            )
        }
        val strong = top != null && (
            (tq.isNotEmpty() && (AccessibilityNodeHelper.norm(top.text) == tq ||
                AccessibilityNodeHelper.norm(top.text).startsWith(tq))) ||
                (dq.isNotEmpty() && (AccessibilityNodeHelper.norm(top.description) == dq ||
                    AccessibilityNodeHelper.norm(top.description).startsWith(dq)))
            )
        if (top != null && !strong && candidates.size > 1) {
            val list = JSONArray()
            candidates.take(6).forEach { c ->
                list.put(
                    JSONObject().put("text", c.label).put("content_description", c.description)
                        .put("clickable", c.clickable),
                )
            }
            return AutomationResult.failed(
                action.name,
                "“${text.ifEmpty { desc }}” is ambiguous on this screen — it is not an exact label and " +
                    "${candidates.size} elements are close. Pick one of the candidates and use its exact label.",
                "ambiguous_match",
                JSONObject().put("candidates", list),
                System.currentTimeMillis() - started,
            )
        }

        var label = text.ifEmpty { desc }
        // Skip-like labels are ambiguous (e.g. Skip intro). Require independent
        // advertisement context before allowing a Skip-Ad action.
        if (VerifiedLearningPolicy.isSkipAdLabel(label) &&
            !VerifiedVisualMemory.hasAdContextMarkers(tree.nodes)
        ) {
            return AutomationResult.failed(
                action.name,
                "A Skip-like control is visible, but this screen does not independently prove an advertisement. " +
                    "I will not guess or substitute Back.",
                "ad_context_not_verified",
                JSONObject().put("package", tree.packageName).put("digest", before),
                System.currentTimeMillis() - started,
            )
        }
        var element: JSONObject? = null
        var refusal: String? = null
        var risky: String? = null
        var tapped: Boolean? = null

        AccessibilityNodeHelper.withNode(
            service,
            top?.text?.ifBlank { null },
            top?.description?.ifBlank { null },
            true,
        ) { node ->
            val nodeLabel = AccessibilityNodeHelper.text(node)
                .ifBlank { node.contentDescription?.toString() ?: "" }
            label = nodeLabel.ifBlank { label }
            element = AccessibilityNodeHelper.describe(node)

            val ris = AutomationPolicy.riskyKeyword(nodeLabel) ?: AutomationPolicy.riskyKeyword(top?.label ?: "")
            when {
                node.isPassword -> {
                    refusal = "That element is a password field. Automation is not allowed to touch it."
                    false
                }
                ris != null && !AutomationPolicy.confirmationFresh() -> {
                    risky = ris
                    false
                }
                else -> {
                    if (ris != null) AutomationPolicy.consumeConfirmation()
                    // Touch the middle of the matched label itself. Clicking a
                    // clickable parent can hit a large container higher up.
                    val screen = screenBounds(service)
                    val box = top?.bounds
                    val touched = box != null && !box.isEmpty &&
                        screen.contains(box.centerX(), box.centerY()) &&
                        gesture(
                            service,
                            Path().apply { moveTo(box.centerX().toFloat(), box.centerY().toFloat()) },
                            60,
                        )
                    tapped = touched || node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    tapped == true
                }
            }
        }

        val elapsed = System.currentTimeMillis() - started
        if (refusal != null) {
            return AutomationResult.blocked(action.name, refusal!!, "sensitive_element", null, elapsed)
        }
        if (risky != null) {
            return AutomationResult.blocked(
                action.name,
                "“$label” is a destructive or irreversible action (matched “$risky”). " +
                    "Call request_user_confirmation first and wait for a yes.",
                "confirmation_required",
                JSONObject().put("element", label).put("matched", risky),
                elapsed,
            )
        }
        if (tapped == null) {
            val nearby = JSONArray()
            AccessibilityNodeHelper.clickables(tree, 12).forEach {
                if (it.label.isNotBlank()) nearby.put(it.label)
            }
            return AutomationResult.failed(
                action.name,
                "No clickable element matched “${text.ifEmpty { desc }}”. Read the screen again — " +
                    "the label may have changed.",
                "element_not_found",
                JSONObject().put("digest", before).put("nearby_clickables", nearby),
                elapsed,
            )
        }
        if (tapped == false) {
            return AutomationResult.failed(
                action.name,
                "Android refused the click on “$label” (disabled, covered, or not clickable).",
                "click_refused",
                JSONObject().put("element", element ?: JSONObject.NULL),
                elapsed,
            )
        }

        waitForIdle(service, 300, 1_500)
        val afterTree = readTree(service)
        val afterSnap = afterTree?.let { snapshot(ctx, it) }
        // A missing/unreadable post-action tree is UNKNOWN, never success.
        // A verified transition requires the same app and a changed live UI digest.
        val screenChanged = afterTree != null &&
            (afterTree.packageName != tree.packageName || afterTree.digest != before)
        val sameAppTransitionVerified = afterTree != null &&
            afterTree.packageName == tree.packageName &&
            afterTree.digest != before
        val targetGone = sameAppTransitionVerified && afterTree!!.nodes.none {
            AccessibilityNodeHelper.norm(it.label) == AccessibilityNodeHelper.norm(label)
        }
        val canLearn = afterTree != null && VerifiedLearningPolicy.shouldLearnSkipAd(
            label = label,
            packageBefore = tree.packageName,
            packageAfter = afterTree.packageName,
            digestBefore = before,
            digestAfter = afterTree.digest,
            targetGone = targetGone,
            adMarkersBefore = VerifiedVisualMemory.hasAdContextMarkers(tree.nodes),
            adMarkersAfter = VerifiedVisualMemory.hasAdUiMarkers(afterTree.nodes),
        )
        val data = JSONObject()
            .put("element", element ?: JSONObject.NULL)
            .put("package", afterTree?.packageName ?: tree.packageName)
            .put("app", afterSnap?.appLabel ?: snap.appLabel)
            .put("digest_before", before)
            .put("digest_after", afterTree?.digest ?: "")
            .put("screen", afterSnap?.toJson() ?: JSONObject.NULL)
            .put("clickable_after", afterSnap?.clickableCount ?: 0)
            .put("screen_changed", screenChanged)
            .put("same_app_transition_verified", sameAppTransitionVerified)

        val metrics = service.resources.displayMetrics
        val learned = if (canLearn) {
            VerifiedVisualMemory.recordVerifiedTap(
                ctx,
                tree.packageName,
                label,
                element,
                metrics.widthPixels,
                metrics.heightPixels,
                "skip_ad_target_gone_and_ad_ui_gone",
            )
        } else false
        if (VerifiedVisualMemory.isSkipAdLabel(label) && !learned) {
            val reason = when {
                afterTree == null -> "post_action_screen_unreadable"
                !sameAppTransitionVerified -> "same_app_transition_not_verified"
                !targetGone -> "target_still_visible_after_action"
                else -> "ad_ui_outcome_not_verified"
            }
            VerifiedVisualMemory.recordFailedTap(ctx, tree.packageName, label, reason)
        }
        data.put(
            "learning_status",
            when {
                learned -> "verified_saved"
                !screenChanged -> "verification_unknown_or_failed"
                targetGone -> "transition_seen_but_outcome_not_proven"
                else -> "target_still_visible_not_learned"
            },
        )

        val skipAdAction = VerifiedVisualMemory.isSkipAdLabel(label)
        val actionVerified = if (skipAdAction) {
            VerifiedLearningPolicy.shouldReportSkipAdSuccess(screenChanged, canLearn)
        } else screenChanged
        return if (actionVerified) {
            AutomationResult.success(
                action.name,
                if (skipAdAction) "Skipped the ad and verified the ad UI disappeared."
                else "Tapped “$label” and verified a screen transition. Read the new screen before the next step.",
                data,
                changed = true,
                durationMs = System.currentTimeMillis() - started,
            )
        } else {
            AutomationResult.failed(
                action.name,
                when {
                    afterTree == null -> "The click on “$label” was sent, but the resulting screen could not be verified. Do not assume success."
                    skipAdAction -> "The Skip action did not produce a verified ad-dismissal. It is not counted as success and will not be learned."
                    else -> "The click on “$label” was sent, but a same-app screen transition was not verified. Do not assume success."
                },
                when {
                    afterTree == null -> "post_action_screen_unreadable"
                    skipAdAction -> "skip_ad_outcome_unverified"
                    else -> "no_verified_screen_transition"
                },
                data,
                System.currentTimeMillis() - started,
            )
        }
    }

    private fun typeText(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.TypeText,
        started: Long,
    ): AutomationResult {
        val text = action.text
        if (text.isEmpty()) {
            return AutomationResult.failed(action.name, "There is no text to type.", "invalid_argument")
        }
        if (text.length > 8000) {
            return AutomationResult.failed(
                action.name,
                "That is too much text for one field (${text.length} characters, limit 8000).",
                "invalid_argument",
            )
        }
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        // A password field elsewhere on the page no longer blocks typing: the
        // field itself is still refused below (node.isPassword).

        var typed: Boolean? = null
        var refusal: String? = null
        var seen = ""
        val editable = AccessibilityNodeHelper.withEditableNode(service) { node ->
            if (node.isPassword) {
                refusal = "That field is a password field."
                false
            } else {
                node.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                val args = Bundle().apply {
                    putCharSequence(
                        AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                        text,
                    )
                }
                val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                typed = ok
                // The node object is a snapshot taken before the edit; without a
                // refresh it still reports the old text/placeholder and a perfectly
                // good ACTION_SET_TEXT looks like "text_not_confirmed".
                val fresh = try { node.refresh() } catch (_: Throwable) { false }
                seen = if (fresh) AccessibilityNodeHelper.text(node) else ""
                ok
            }
        }

        val elapsed = System.currentTimeMillis() - started
        if (refusal != null) {
            return AutomationResult.blocked(action.name, refusal!!, "sensitive_element", null, elapsed)
        }
        if (editable == null) {
            val fields = JSONArray()
            AccessibilityNodeHelper.editableNodes(tree).forEach { fields.put(it.toJson()) }
            return AutomationResult.failed(
                action.name,
                "No text field is focused or present. Tap the search box or input field first, then type.",
                "no_input_field",
                JSONObject().put("fields", fields),
                elapsed,
            )
        }
        if (typed != true) {
            return AutomationResult.failed(
                action.name,
                "Android refused ACTION_SET_TEXT on that field (some apps block programmatic editing). " +
                    "It may still accept a real tap into the field.",
                "text_refused",
                null,
                elapsed,
            )
        }
        // Confirmation that the text actually landed — not just "we asked".
        // Apps may normalise whitespace or clip very long input, so compare the
        // beginning of the text, whitespace-insensitively.
        fun squash(v: String) = v.replace(Regex("\\s+"), " ").trim()
        val landed = squash(seen) == squash(text) || squash(seen).contains(squash(text).take(60))
        if (!landed && seen.isNotBlank()) {
            return AutomationResult.failed(
                action.name,
                "The field shows something other than what was typed (the app may format its input). " +
                    "Read the screen before submitting.",
                "text_not_confirmed",
                JSONObject().put("confirmed", false),
                elapsed,
            )
        }

        var submitted = false
        var submitMode = ""
        if (action.submit) {
            val before = readTree(service)?.digest ?: ""
            if (Build.VERSION.SDK_INT >= 30) {
                AccessibilityNodeHelper.withEditableNode(service) { node ->
                    node.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                }
                submitMode = "ime_enter"
            }
            waitForIdle(service, 300, 1_500)
            val after = readTree(service)?.digest ?: ""
            submitted = after != before
            if (!submitted) {
                // Many search boxes have a dedicated button instead of an IME action.
                AccessibilityNodeHelper.withNode(service, "search", "search", true) { node ->
                    node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                }
                submitMode = "search_button"
                waitForIdle(service, 300, 1_500)
                submitted = (readTree(service)?.digest ?: "") != after
            }
        }

        waitForIdle(service, 250, 1_500)
        val afterTree = readTree(service)
        val afterSnap = afterTree?.let { snapshot(ctx, it) }
        val data = JSONObject()
            .put("chars", text.length)
            .put("typed", true)
            .put("submitted", submitted)
            .put("submit_mode", submitMode)
            .put("package", afterTree?.packageName ?: tree.packageName)
            .put("app", afterSnap?.appLabel ?: snap.appLabel)
            .put("digest_after", afterTree?.digest ?: "")
            .put("screen", afterSnap?.toJson() ?: JSONObject.NULL)

        if (action.submit && !submitted) {
            return AutomationResult.failed(
                action.name,
                "The text was entered, but nothing happened when submitting. There may be no search button " +
                    "and no IME action on this field — read the screen and tap the right control.",
                "submit_failed",
                data,
                System.currentTimeMillis() - started,
            )
        }
        return AutomationResult.success(
            action.name,
            if (submitted) {
                "Typed ${text.length} characters and submitted. Read the screen to confirm what changed."
            } else {
                "Typed ${text.length} characters. Read the screen to confirm what changed."
            },
            data,
            changed = true,
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun scrollScreen(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.ScrollScreen,
        started: Long,
    ): AutomationResult {
        val dir = action.direction.trim().lowercase(Locale.ROOT)
        val forward = dir == "down" || dir == "forward"
        val backward = dir == "up" || dir == "backward"
        val left = dir == "left"
        val right = dir == "right"
        if (!forward && !backward && !left && !right) {
            return AutomationResult.failed(
                action.name,
                "Direction must be up, down, left or right.",
                "invalid_argument",
            )
        }

        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        val before = tree.digest
        val hadScrollable = tree.nodes.any { it.scrollable && it.visible }

        var via = "node_action"
        val actionId = when {
            forward -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            backward -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            left -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT.id
            else -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT.id
        }

        val performed = AccessibilityNodeHelper.withScrollableNode(service) { node ->
            val ok = node.performAction(actionId)
            if (ok) {
                true
            } else {
                val r = Rect().also { node.getBoundsInScreen(it) }
                via = "gesture_on_content"
                swipe(service, r, dir)
            }
        } ?: run {
            via = "gesture_on_screen"
            swipe(service, screenBounds(service), dir)
        }

        waitForIdle(service, 300, 1_500)
        val afterTree = readTree(service)
        val changed = afterTree == null || afterTree.digest != before
        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject()
            .put("direction", dir)
            .put("via", via)
            .put("scrollable_present", hadScrollable)
            .put("digest_before", before)
            .put("digest_after", afterTree?.digest ?: "")
            .put("package", afterTree?.packageName ?: tree.packageName)

        if (!performed) {
            return AutomationResult.failed(
                action.name,
                "Nothing on this screen accepted a $dir scroll (no scrollable container and the gesture " +
                    "was rejected). Read the screen to see what is actually there.",
                "scroll_refused",
                data,
                elapsed,
            )
        }
        return if (changed) {
            AutomationResult.success(
                action.name,
                "Scrolled $dir; the screen changed. Read it before acting.",
                data,
                changed = true,
                durationMs = elapsed,
            )
        } else {
            AutomationResult.failed(
                action.name,
                "The $dir scroll was accepted but no visible content moved — probably already at the end " +
                    "of the list.",
                "no_visible_change",
                data,
                elapsed,
            )
        }
    }



    /** Visible text boxes in reading order, each with the instruction text printed above it. */
    private fun listInputFields(
        ctx: Context,
        service: AmitAccessibilityService,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service) ?: return unreadable("list_input_fields", started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked("list_input_fields", it, started) }
        val fields = tree.nodes
            .filter { it.editable && it.visible && it.enabled }
            .sortedWith(compareBy({ it.bounds.top }, { it.bounds.left }))
        val others = tree.nodes
            .filter { !it.editable && (it.text.isNotBlank() || it.description.isNotBlank()) }
            .sortedWith(compareBy({ it.bounds.top }, { it.bounds.left }))
        val out = JSONArray()
        fields.forEachIndexed { i, f ->
            val prevBottom = if (i > 0) fields[i - 1].bounds.bottom else 0
            val above = others.filter {
                it.bounds.top >= prevBottom - 4 && it.bounds.bottom <= f.bounds.top + 8
            }.map { it.text.ifBlank { it.description }.trim() }.filter { it.isNotBlank() }.distinct()
            val sameRow = others.filter {
                it.bounds.right <= f.bounds.left + 4 &&
                    it.bounds.bottom > f.bounds.top && it.bounds.top < f.bounds.bottom
            }.map { it.text.ifBlank { it.description }.trim() }.filter { it.isNotBlank() }
            val label = (sameRow.lastOrNull() ?: above.lastOrNull() ?: f.hint).ifBlank { f.description }
            var instructions = above.joinToString(" | ")
            if (instructions.length > 700) instructions = "…" + instructions.takeLast(700)
            out.put(
                JSONObject()
                    .put("index", i)
                    .put("label", label)
                    .put("instructions_above", instructions)
                    .put("hint", f.hint)
                    .put("current_text", if (f.password) "" else f.text.take(200))
                    .put("password", f.password)
                    .put("tall_box", f.bounds.height() > 260)
                    .put("bounds", JSONObject().put("l", f.bounds.left).put("t", f.bounds.top)
                        .put("r", f.bounds.right).put("b", f.bounds.bottom)),
            )
        }
        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject().put("fields", out).put("count", fields.size).put("package", tree.packageName)
        if (fields.isEmpty()) {
            return AutomationResult.failed(
                "list_input_fields",
                "No visible text box on this screen. Scroll to the form, or tap the field once so it appears, then call this again.",
                "no_input_field",
                data,
                elapsed,
            )
        }
        return AutomationResult.success(
            "list_input_fields",
            "${fields.size} visible text box(es). Read each one's instructions_above, write a suitable answer, then call fill_fields. Scroll and call this again for the rest of the form.",
            data,
            changed = false,
            durationMs = elapsed,
        )
    }

    private fun fillFields(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.FillFields,
        started: Long,
    ): AutomationResult {
        if (action.entries.isEmpty()) {
            return AutomationResult.failed(action.name, "Give at least one field to fill.", "invalid_argument")
        }
        val first = readTree(service) ?: return unreadable(action.name, started)
        snapshot(ctx, first).sensitive?.let { return sensitiveBlocked(action.name, it, started) }

        val results = JSONArray()
        var filled = 0
        for ((index, text) in action.entries.take(12)) {
            var refusal: String? = null
            var ok = false
            var seen = ""
            val node = AccessibilityNodeHelper.withEditableAtIndex(service, index) { n ->
                if (n.isPassword) {
                    refusal = "password field — never filled"
                    false
                } else {
                    n.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                    val args = Bundle().apply {
                        putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
                    }
                    ok = n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                    val fresh = try { n.refresh() } catch (_: Throwable) { false }
                    seen = if (fresh) AccessibilityNodeHelper.text(n) else ""
                    ok
                }
            }
            val entry = JSONObject().put("index", index)
            when {
                node == null -> entry.put("ok", false).put("reason", "no visible text box with this index (scroll moved? call list_input_fields again)")
                refusal != null -> entry.put("ok", false).put("reason", refusal)
                !ok -> entry.put("ok", false).put("reason", "the app refused programmatic text; tap the box and use type_text")
                else -> {
                    filled++
                    entry.put("ok", true).put("confirmed", seen.trim().isNotEmpty() && (seen.trim() == text.trim() || seen.contains(text.trim().take(40))))
                }
            }
            results.put(entry)
            settle(180)
        }
        waitForIdle(service, 250, 1_500)
        val total = action.entries.take(12).size
        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject().put("results", results).put("filled", filled).put("requested", total)
        return if (filled == total) {
            AutomationResult.success(action.name, "Filled $filled of $total fields. Read the screen to confirm, then scroll for more.", data, changed = true, durationMs = elapsed)
        } else {
            AutomationResult.failed(action.name, "Filled $filled of $total fields. See results for the ones that failed.", "partial_fill", data, elapsed)
        }
    }

    /** Tap exact pixels with a real touch gesture (works on unlabeled / custom-drawn controls). */
    private fun tapAt(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.TapAt,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service)
        if (tree != null) {
            val snap = snapshot(ctx, tree)
            snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        }
        val b = screenBounds(service)
        if (action.x !in b.left until b.right || action.y !in b.top until b.bottom) {
            return AutomationResult.failed(
                action.name,
                "(${action.x}, ${action.y}) is outside the screen (${b.width()}x${b.height()}).",
                "invalid_argument",
                JSONObject().put("width", b.width()).put("height", b.height()),
                System.currentTimeMillis() - started,
            )
        }
        val before = tree?.digest ?: ""
        var tapX = action.x
        var tapY = action.y
        var snappedTo: String? = null
        if (!action.longPress) {
            snapToClickable(service, tree, tapX, tapY, b)?.let { (pt, label) ->
                tapX = pt.first
                tapY = pt.second
                snappedTo = label
            }
        }
        val path = Path().apply { moveTo(tapX.toFloat(), tapY.toFloat()) }
        // Skydive-style visible pointer: a ring where the agent is about to touch.
        try {
            AnnotationOverlay.pulse(service, tapX, tapY)
        } catch (_: Throwable) {
        }
        val ok = gesture(service, path, if (action.longPress) 700 else 60)
        val elapsed = System.currentTimeMillis() - started
        if (!ok) {
            return AutomationResult.failed(
                action.name,
                "Android did not accept the tap gesture. Read the screen and try a labelled element instead.",
                "gesture_refused",
                null,
                elapsed,
            )
        }
        waitForIdle(service, 300, 1_500)
        val after = readTree(service)
        val changed = after == null || after.digest != before
        val data = JSONObject().put("x", tapX).put("y", tapY).put("long_press", action.longPress)
            .put("requested_x", action.x).put("requested_y", action.y)
            .put("digest_before", before).put("digest_after", after?.digest ?: "")
        if (snappedTo != null) data.put("snapped_to", snappedTo)
        return if (changed) {
            val note = if (snappedTo != null) " (moved to the nearby control “$snappedTo”)" else ""
            AutomationResult.success(action.name, "Tapped$note; the screen changed. Read it before the next step.", data, changed = true, durationMs = elapsed)
        } else {
            AutomationResult.failed(action.name, "Tapped, but the screen did not change. Read the screen and pick a different spot.", "no_visible_change", data, elapsed)
        }
    }

    /* ------------------- numbered elements (get_screen_marks / tap_index) ------------------- */

    /**
     * Read the screen and number every tappable element. The list is remembered
     * (ScreenMarks.current) so tap_index can refer to it by number.
     */
    private fun screenMarks(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.GetScreenMarks,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        val marks = ScreenMarks.remember(tree, screenBounds(service), action.limit)
        return AutomationResult.success(
            action.name,
            "${marks.marks.size} numbered element${if (marks.marks.size == 1) "" else "s"}. " +
                "Use tap_index with the number; for anything not listed use tap_element or tap_at.",
            ScreenMarks.toJson(marks, ScreenMarks.visibleTexts(tree)),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    /**
     * Tap element [AutomationAction.TapIndex.index] of the last numbered list.
     *
     * 1. the element is looked up again on the LIVE screen (same label / class / id);
     * 2. gone, or the app changed -> nothing is tapped; the fresh numbered list goes back;
     * 3. found -> a real touch at its live centre (node ACTION_CLICK only if the touch is refused);
     * 4. the result carries the NEW numbered list when the screen changed, so the model
     *    usually needs no extra read before its next step.
     *
     * Old tools (tap_element, tap_at) are never involved unless the model calls them.
     */
    private fun tapIndex(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.TapIndex,
        started: Long,
    ): AutomationResult {
        val saved = ScreenMarks.current
        if (saved == null || System.currentTimeMillis() - saved.at > ScreenMarks.MAX_AGE_MS) {
            return AutomationResult.failed(
                action.name,
                "There is no recent numbered list. Call get_screen_marks first, then tap_index. " +
                    "Or use tap_element / tap_at.",
                "marks_missing",
                null,
                System.currentTimeMillis() - started,
            )
        }
        val old = saved.marks.firstOrNull { it.index == action.index }
            ?: return AutomationResult.failed(
                action.name,
                "There is no element ${action.index}; the last list has 1 to ${saved.marks.size}.",
                "invalid_argument",
                null,
                System.currentTimeMillis() - started,
            )

        val tree = readTree(service) ?: return unreadable(action.name, started)
        val snap = snapshot(ctx, tree)
        snap.sensitive?.let { return sensitiveBlocked(action.name, it, started) }
        val screen = screenBounds(service)

        // Always re-number first, so the answer to a refusal carries the real, current list.
        val freshCandidates = ScreenMarks.candidates(tree, screen, ScreenMarks.MAX_MARKS * 2)
        val density = service.resources.displayMetrics.density
        val tight = (28f * density).toInt()
        val loose = screen.height() / 2
        val match = if (tree.packageName == saved.packageName) {
            MarkPolicy.matchLive(
                old.item,
                freshCandidates.map { MarkPolicy.Item(it.label, it.className, it.viewId, ScreenMarks.toBox(it.bounds)) },
                tight,
                loose,
            )
        } else null

        if (match == null) {
            val fresh = ScreenMarks.remember(tree, screen, 60)
            return AutomationResult.failed(
                action.name,
                "Element ${action.index} (“${old.node.label.take(40)}”) is no longer on the screen, so nothing was tapped. " +
                    "Here is the current numbered list; pick again, or use tap_element / tap_at.",
                "mark_stale",
                ScreenMarks.toJson(fresh, ScreenMarks.visibleTexts(tree)),
                System.currentTimeMillis() - started,
            )
        }

        val live = freshCandidates[match.liveIndex]
        val label = live.label

        // Same guards as tap_element: destructive labels need a fresh yes, Skip needs ad context.
        val risky = AutomationPolicy.riskyKeyword(label)
        if (risky != null && !AutomationPolicy.confirmationFresh()) {
            return AutomationResult.blocked(
                action.name,
                "“$label” is a destructive or irreversible action (matched “$risky”). " +
                    "Call request_user_confirmation first and wait for a yes.",
                "confirmation_required",
                JSONObject().put("element", label).put("matched", risky),
                System.currentTimeMillis() - started,
            )
        }
        if (VerifiedLearningPolicy.isSkipAdLabel(label) && !VerifiedVisualMemory.hasAdContextMarkers(tree.nodes)) {
            return AutomationResult.failed(
                action.name,
                "A Skip-like control is visible, but this screen does not independently prove an advertisement. " +
                    "I will not guess.",
                "ad_context_not_verified",
                JSONObject().put("package", tree.packageName).put("digest", tree.digest),
                System.currentTimeMillis() - started,
            )
        }
        if (risky != null) AutomationPolicy.consumeConfirmation()

        val before = tree.digest
        val tapX = live.bounds.centerX().coerceIn(screen.left, screen.right - 1)
        val tapY = live.bounds.centerY().coerceIn(screen.top, screen.bottom - 1)
        try {
            AnnotationOverlay.pulse(service, tapX, tapY)
        } catch (_: Throwable) {
        }
        var via = "touch"
        var ok = gesture(service, Path().apply { moveTo(tapX.toFloat(), tapY.toFloat()) }, if (action.longPress) 700 else 60)
        if (!ok && !action.longPress && label.isNotBlank()) {
            var clicked = false
            AccessibilityNodeHelper.withNode(
                service,
                live.text.ifBlank { null },
                live.description.ifBlank { null },
                true,
            ) { node ->
                clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                clicked
            }
            ok = clicked
            via = "node_click"
        }
        val elapsed = System.currentTimeMillis() - started
        if (!ok) {
            return AutomationResult.failed(
                action.name,
                "Android did not accept the tap on element ${action.index}. Try tap_element or tap_at.",
                "gesture_refused",
                null,
                elapsed,
            )
        }

        waitForSettle(service)
        var after = readTree(service)
        var changed = after == null || after.digest != before
        if (!changed) {
            // Second chance with the old, slower wait: a device may deliver events late.
            waitForIdle(service, 300, 1_500)
            after = readTree(service)
            changed = after == null || after.digest != before
        }

        val data = JSONObject()
            .put("index", action.index)
            .put("label", label.take(80))
            .put("x", tapX).put("y", tapY)
            .put("via", via)
            .put("moved_px", match.movedPx)
            .put("digest_before", before)
            .put("digest_after", after?.digest ?: "")
        if (!changed) {
            return AutomationResult.failed(
                action.name,
                "Tapped element ${action.index} (“${label.take(40)}”) but the screen did not change. " +
                    "Read the screen again and pick another way.",
                "no_visible_change",
                data,
                System.currentTimeMillis() - started,
            )
        }
        // Hand back the NEW numbered list so the next step needs no separate read.
        if (after != null) {
            val afterSnap = snapshot(ctx, after)
            if (afterSnap.sensitive == null) {
                val fresh = ScreenMarks.remember(after, screen, 60)
                data.put("screen", ScreenMarks.toJson(fresh, ScreenMarks.visibleTexts(after)))
            } else {
                ScreenMarks.clear()
                data.put("screen_note", "The new screen looks sensitive, so it is not listed.")
            }
        } else {
            ScreenMarks.clear()
        }
        recordStepIfRecording(tree, live, screen)
        return AutomationResult.success(
            action.name,
            "Tapped element ${action.index} (“${label.take(40)}”); the screen changed. The new numbered list is in data.screen.",
            data,
            changed = true,
            durationMs = System.currentTimeMillis() - started,
        )
    }

    /* ------------------------ zero-AI playbooks (Module 4) ------------------------ */

    @Volatile private var recFlow: String? = null
    private val recSteps = ArrayList<UiFingerprintPolicy.Step>()
    @Volatile private var recStartedAt = 0L
    private const val REC_MAX_AGE_MS = 10 * 60_000L

    private fun fingerprintOf(
        n: AccessibilityNodeHelper.UiNode,
        tree: AccessibilityNodeHelper.Tree,
        screen: Rect,
    ): UiFingerprintPolicy.Fingerprint? = UiFingerprintPolicy.make(
        viewId = n.viewId,
        text = n.text.ifBlank { n.description },
        className = n.className,
        screenHash = UiFingerprintPolicy.structureHash(tree.nodes.map { it.viewId }),
        left = n.bounds.left - screen.left, top = n.bounds.top - screen.top,
        right = n.bounds.right - screen.left, bottom = n.bounds.bottom - screen.top,
        screenW = screen.width(), screenH = screen.height(),
    )

    /** Called after a verified tap_index. While recording, remember a light fingerprint of that control. */
    private fun recordStepIfRecording(tree: AccessibilityNodeHelper.Tree, live: AccessibilityNodeHelper.UiNode, screen: Rect) {
        if (recFlow == null) return
        if (System.currentTimeMillis() - recStartedAt > REC_MAX_AGE_MS) { recFlow = null; recSteps.clear(); return }
        val fp = fingerprintOf(live, tree, screen) ?: return
        val risky = AutomationPolicy.riskyKeyword(live.label) != null
        if (!UiFingerprintPolicy.isRecordable(fp, live.password, risky)) return
        synchronized(recSteps) {
            if (recSteps.size < UiFingerprintPolicy.MAX_STEPS) recSteps.add(UiFingerprintPolicy.Step(tree.packageName, fp))
        }
    }

    private fun playbookRecord(ctx: Context, action: AutomationAction.PlaybookRecord, started: Long): AutomationResult {
        val flow = UiFingerprintPolicy.cleanFlowName(action.flow)
        if (flow.isEmpty()) return AutomationResult.failed(action.name, "Give the flow a short name.", "invalid_argument")
        if (action.start) {
            synchronized(recSteps) { recSteps.clear() }
            recFlow = flow
            recStartedAt = System.currentTimeMillis()
            return AutomationResult.success(
                action.name,
                "Recording “$flow”. Do the flow with get_screen_marks + tap_index; each safe tap is remembered. " +
                    "Call playbook_record with start=false when it is finished.",
                JSONObject().put("flow", flow), durationMs = System.currentTimeMillis() - started,
            )
        }
        val active = recFlow
        if (active == null || active != flow) {
            return AutomationResult.failed(action.name, "“$flow” is not being recorded.", "not_recording")
        }
        val steps = synchronized(recSteps) { recSteps.toList().also { recSteps.clear() } }
        recFlow = null
        if (steps.isEmpty()) {
            return AutomationResult.failed(action.name, "No safe tap_index step was recorded, so nothing was saved.", "nothing_recorded")
        }
        if (!VerifiedVisualMemory.savePlaybook(ctx, flow, steps)) {
            return AutomationResult.failed(action.name, "The playbook could not be saved.", "save_failed")
        }
        return AutomationResult.success(
            action.name,
            "Playbook “$flow” saved with ${steps.size} steps. playbook_replay runs it with no model call.",
            JSONObject().put("flow", flow).put("steps", steps.size), durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun playbookList(ctx: Context, started: Long): AutomationResult {
        val arr = JSONArray()
        VerifiedVisualMemory.listPlaybooks(ctx).forEach {
            arr.put(
                JSONObject().put("flow", it.flow).put("steps", it.steps.size).put("status", it.status)
                    .put("runs", it.runCount).put("heals", it.healCount)
                    .put("package", it.steps.firstOrNull()?.packageName ?: ""),
            )
        }
        return AutomationResult.success(
            "playbook_list", "${arr.length()} playbooks saved.", JSONObject().put("playbooks", arr),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun playbookReplay(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.PlaybookReplay,
        started: Long,
    ): AutomationResult {
        val flow = UiFingerprintPolicy.cleanFlowName(action.flow)
        val pb = VerifiedVisualMemory.loadPlaybook(ctx, flow)
            ?: return AutomationResult.failed(action.name, "There is no playbook called “$flow”.", "playbook_missing")
        if (pb.status == "quarantined") {
            return AutomationResult.failed(
                action.name,
                "Playbook “$flow” failed ${UiFingerprintPolicy.QUARANTINE_AFTER_FAILS} times in a row and is paused. Record it again.",
                "playbook_quarantined",
            )
        }
        if (action.fromStep < 0 || action.fromStep >= pb.steps.size) {
            return AutomationResult.failed(action.name, "fromStep must be 0 to ${pb.steps.size - 1}.", "invalid_argument")
        }
        var done = 0
        var healed = 0
        for (i in action.fromStep until pb.steps.size) {
            if (cancelRequested) return AutomationResult.cancelled(action.name, "Playbook stopped.")
            val step = pb.steps[i]
            val tree = readTree(service) ?: return unreadable(action.name, started)
            snapshot(ctx, tree).sensitive?.let { return sensitiveBlocked(action.name, it, started) }
            if (tree.packageName != step.packageName) {
                return AutomationResult.failed(
                    action.name,
                    "Step ${i + 1} belongs to ${step.packageName} but ${tree.packageName} is in front. Nothing was tapped.",
                    "playbook_wrong_app",
                    JSONObject().put("step", i).put("expected", step.packageName).put("actual", tree.packageName),
                    System.currentTimeMillis() - started,
                )
            }
            val screen = screenBounds(service)
            val pairs = ScreenMarks.candidates(tree, screen, ScreenMarks.MAX_MARKS * 2)
                .mapNotNull { n -> fingerprintOf(n, tree, screen)?.let { n to it } }
            val liveFps = pairs.map { it.second }
            var match = UiFingerprintPolicy.matchLive(step.fp, liveFps)
            var healedFp: UiFingerprintPolicy.Fingerprint? = null
            if (match == null) {
                // Drift (app update, moved control): try the cheap local relocate for this ONE step first.
                match = UiFingerprintPolicy.relocate(step.fp, liveFps)
                if (match != null) healedFp = liveFps[match.liveIndex]
            }
            if (match == null) {
                // Still unknown: number the screen so a single vision pick can name the control (see playbook_heal).
                val fresh = ScreenMarks.remember(tree, screen, 60)
                return AutomationResult.failed(
                    action.name,
                    "Step ${i + 1} of ${pb.steps.size} (“${step.fp.text.take(40)}”) is not where it was; the app probably changed. " +
                        "Only this step needs eyes: pick its new element from data.screen, then call playbook_heal.",
                    "playbook_drift",
                    JSONObject().put("flow", flow).put("step", i).put("total", pb.steps.size)
                        .put("expected_text", step.fp.text).put("expected_view_id", step.fp.viewId)
                        .put("steps_done", done)
                        .put("screen", ScreenMarks.toJson(fresh, ScreenMarks.visibleTexts(tree))),
                    System.currentTimeMillis() - started,
                )
            }
            val live = pairs[match.liveIndex].first
            val label = live.label
            val risky = AutomationPolicy.riskyKeyword(label)
            if (risky != null) {
                return AutomationResult.blocked(
                    action.name,
                    "Step ${i + 1} (“${label.take(40)}”) is a destructive action (matched “$risky”); a playbook never does that on its own.",
                    "confirmation_required",
                    JSONObject().put("step", i),
                    System.currentTimeMillis() - started,
                )
            }
            val before = tree.digest
            val tapX = live.bounds.centerX().coerceIn(screen.left, screen.right - 1)
            val tapY = live.bounds.centerY().coerceIn(screen.top, screen.bottom - 1)
            try { AnnotationOverlay.pulse(service, tapX, tapY) } catch (_: Throwable) { }
            var ok = gesture(service, Path().apply { moveTo(tapX.toFloat(), tapY.toFloat()) }, 60)
            if (!ok && label.isNotBlank()) {
                var clicked = false
                AccessibilityNodeHelper.withNode(service, live.text.ifBlank { null }, live.description.ifBlank { null }, true) { node ->
                    clicked = node.performAction(AccessibilityNodeInfo.ACTION_CLICK); clicked
                }
                ok = clicked
            }
            if (!ok) {
                VerifiedVisualMemory.recordPlaybookRun(ctx, flow, false)
                return AutomationResult.failed(
                    action.name, "Android did not accept the tap for step ${i + 1}.", "gesture_refused",
                    JSONObject().put("step", i), System.currentTimeMillis() - started,
                )
            }
            waitForSettle(service)
            var after = readTree(service)
            var changed = after == null || after.digest != before
            if (!changed) {
                waitForIdle(service, 300, 1_500)
                after = readTree(service)
                changed = after == null || after.digest != before
            }
            if (!changed) {
                VerifiedVisualMemory.recordPlaybookRun(ctx, flow, false)
                return AutomationResult.failed(
                    action.name, "Step ${i + 1} (“${label.take(40)}”) was tapped but the screen did not change.",
                    "no_visible_change", JSONObject().put("step", i).put("steps_done", done),
                    System.currentTimeMillis() - started,
                )
            }
            if (healedFp != null && VerifiedVisualMemory.healPlaybookStep(ctx, flow, i, healedFp)) healed++
            done++
        }
        val status = VerifiedVisualMemory.recordPlaybookRun(ctx, flow, true)
        Log.i("JarvisSovereign", "Playbook | flow=$flow steps=$done healed=$healed ai_calls=0 status=$status")
        return AutomationResult.success(
            action.name,
            "Playbook “$flow” ran $done steps with no model call" + (if (healed > 0) " ($healed steps repaired locally)." else "."),
            JSONObject().put("flow", flow).put("steps_done", done).put("healed_steps", healed).put("ai_calls", 0),
            changed = true, durationMs = System.currentTimeMillis() - started,
        )
    }

    private fun playbookHeal(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.PlaybookHeal,
        started: Long,
    ): AutomationResult {
        val flow = UiFingerprintPolicy.cleanFlowName(action.flow)
        if (action.markIndex <= 0) {
            val status = VerifiedVisualMemory.recordPlaybookRun(ctx, flow, false)
            return AutomationResult.failed(
                action.name, "Could not repair step ${action.stepIndex + 1}; the playbook is now “$status”.", "playbook_heal_given_up",
            )
        }
        val saved = ScreenMarks.current
        if (saved == null || System.currentTimeMillis() - saved.at > ScreenMarks.MAX_AGE_MS) {
            return AutomationResult.failed(action.name, "There is no recent numbered list. Replay again to get one.", "marks_missing")
        }
        val old = saved.marks.firstOrNull { it.index == action.markIndex }
            ?: return AutomationResult.failed(action.name, "There is no element ${action.markIndex}.", "invalid_argument")
        val tree = readTree(service) ?: return unreadable(action.name, started)
        if (tree.packageName != saved.packageName) {
            return AutomationResult.failed(action.name, "The app in front changed; replay again.", "mark_stale")
        }
        val screen = screenBounds(service)
        val cands = ScreenMarks.candidates(tree, screen, ScreenMarks.MAX_MARKS * 2)
        val density = service.resources.displayMetrics.density
        val m = MarkPolicy.matchLive(
            old.item,
            cands.map { MarkPolicy.Item(it.label, it.className, it.viewId, ScreenMarks.toBox(it.bounds)) },
            (28f * density).toInt(), screen.height() / 2,
        ) ?: return AutomationResult.failed(action.name, "Element ${action.markIndex} is gone; replay again.", "mark_stale")
        val live = cands[m.liveIndex]
        val risky = AutomationPolicy.riskyKeyword(live.label)
        val fp = fingerprintOf(live, tree, screen)
        if (fp == null || !UiFingerprintPolicy.isRecordable(fp, live.password, risky != null)) {
            return AutomationResult.blocked(action.name, "That control cannot be stored in a playbook.", "not_recordable")
        }
        if (!VerifiedVisualMemory.healPlaybookStep(ctx, flow, action.stepIndex, fp)) {
            return AutomationResult.failed(action.name, "Step ${action.stepIndex + 1} of “$flow” does not exist.", "invalid_argument")
        }
        return AutomationResult.success(
            action.name,
            "Step ${action.stepIndex + 1} repaired. Call playbook_replay with from_step=${action.stepIndex} to continue.",
            JSONObject().put("flow", flow).put("step", action.stepIndex),
            durationMs = System.currentTimeMillis() - started,
        )
    }

    /**
     * Smart settle: stop waiting as soon as the screen has had no real change for
     * 150 ms, or at once-ish (600 ms) when nothing changed at all, capped at 1.5 s.
     * With AutomationState.smartSettle off this is exactly the old waitForIdle.
     */
    private fun waitForSettle(
        service: AmitAccessibilityService,
        firstEventMs: Long = 600,
        quietMs: Long = 150,
        capMs: Long = 1_500,
    ) {
        if (!AutomationState.smartSettle) {
            waitForIdle(service, 300, capMs)
            return
        }
        val start = System.currentTimeMillis()
        while (true) {
            val now = System.currentTimeMillis()
            val last = AutomationState.uiChangeAt.takeIf { it >= start }
            if (MarkPolicy.settleDecision(start, now, last, firstEventMs, quietMs, capMs) != null) return
            settle(30)
        }
    }

    private fun systemButton(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction.SystemButton,
        started: Long,
    ): AutomationResult {
        val which = action.which.trim().lowercase(Locale.ROOT)
        val id = when (which) {
            "home" -> AccessibilityService.GLOBAL_ACTION_HOME
            "recents" -> AccessibilityService.GLOBAL_ACTION_RECENTS
            "notifications" -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS
            else -> return AutomationResult.failed(
                action.name,
                "which must be home, recents, notifications or quick_settings.",
                "invalid_argument",
            )
        }
        val sent = performGlobal(service, id)
        val elapsed = System.currentTimeMillis() - started
        if (!sent) return AutomationResult.failed(action.name, "Android refused the $which button.", "button_refused", null, elapsed)
        waitForIdle(service, 300, 1_500)
        return AutomationResult.success(action.name, "Pressed $which. Read the screen before the next step.", JSONObject().put("which", which), changed = true, durationMs = elapsed)
    }

    private fun pressBack(
        ctx: Context,
        service: AmitAccessibilityService,
        started: Long,
    ): AutomationResult {
        val tree = readTree(service)
        if (tree != null && VerifiedLearningPolicy.shouldBlockBack(tree.nodes.map { it.label })) {
            return AutomationResult.failed(
                "press_back",
                "Back was blocked because advertisement or Skip UI is visible. For Skip Ad, use the verified ad-specific Skip control instead.",
                "back_blocked_for_ad_or_skip_ui",
                JSONObject().put("package", tree.packageName).put("digest", tree.digest),
                System.currentTimeMillis() - started,
            )
        }
        val before = tree?.digest ?: ""
        val beforePkg = tree?.packageName ?: foregroundPackage(service)
        val sent = performGlobal(service, AccessibilityService.GLOBAL_ACTION_BACK)
        if (!sent) {
            return AutomationResult.failed(
                "press_back",
                "Android refused the global back gesture.",
                "back_refused",
                durationMs = System.currentTimeMillis() - started,
            )
        }
        waitForIdle(service, 300, 1_500)
        val afterTree = readTree(service)
        val afterPkg = afterTree?.packageName ?: foregroundPackage(service)
        val changed = afterPkg != beforePkg || (afterTree != null && afterTree.digest != before)
        val elapsed = System.currentTimeMillis() - started
        val data = JSONObject()
            .put("package_before", beforePkg)
            .put("package_after", afterPkg)
            .put("digest_before", before)
            .put("digest_after", afterTree?.digest ?: "")
        return if (changed) {
            AutomationResult.success(
                "press_back",
                "Went back to ${appLabel(ctx, afterPkg).ifBlank { afterPkg }}. Read the screen before the next step.",
                data,
                changed = true,
                durationMs = elapsed,
            )
        } else {
            AutomationResult.failed(
                "press_back",
                "Back was sent but the screen did not change — this is probably the app's root screen.",
                "no_visible_change",
                data,
                elapsed,
            )
        }
    }

    /* --------------------------- service callbacks -------------------------- */

    fun onServiceConnected(service: AmitAccessibilityService) {
        val pkg = service.rootInActiveWindow?.packageName?.toString() ?: ""
        if (pkg.isNotBlank()) {
            AutomationState.currentPackage = pkg
            AutomationState.currentAppLabel = appLabel(service, pkg)
        }
        // A rebind means the service is back: the old "it was turned off"
        // reason is stale and must not colour the status card.
        if (AutomationState.blockedReason.contains("service was turned off", ignoreCase = true)) {
            AutomationState.blockedReason = ""
            if (AutomationState.status == AutomationState.STATUS_STOPPED ||
                AutomationState.status == AutomationState.STATUS_BLOCKED
            ) {
                AutomationState.status = AutomationState.STATUS_IDLE
            }
        }
        AutomationState.emitState()
    }

    fun onWindowChanged(service: AmitAccessibilityService, pkg: String, className: String) {
        if (pkg.isBlank()) return
        if (pkg != AutomationState.currentPackage) {
            AutomationState.currentPackage = pkg
            AutomationState.currentAppLabel = appLabel(service, pkg)
            AutomationState.emitState()
        }
        if (isTargetableApp(service, pkg)) lastExternalPackage = pkg
    }

    /**
     * The app the user was in before AmitAI came to the front (wake word, live
     * mode, notification). Phone actions are aimed at THIS app, never at AmitAI's own
     * voice screen.
     */
    @Volatile private var lastExternalPackage: String = ""

    private fun isTargetableApp(ctx: Context, pkg: String): Boolean {
        if (pkg.isBlank() || pkg == ctx.packageName) return false
        if (pkg == "com.android.systemui") return false
        val p = pkg.lowercase()
        // keyboards and other input-method windows are never the target
        return !(p.contains("inputmethod") || p.contains("keyboard"))
    }

    /** Actions that read or touch the screen of some OTHER app. */
    private fun needsExternalScreen(action: AutomationAction): Boolean = when (action) {
        is AutomationAction.GetScreenContent,
        is AutomationAction.GetScreenText,
        is AutomationAction.FindElement,
        is AutomationAction.GetClickableElements,
        is AutomationAction.TapElement,
        is AutomationAction.SkipAd,
        is AutomationAction.TypeText,
        is AutomationAction.ScrollScreen,
        is AutomationAction.ListInputFields,
        is AutomationAction.FillFields,
        is AutomationAction.GetScreenMarks,
        is AutomationAction.TapIndex,
        is AutomationAction.PlaybookReplay,
        is AutomationAction.PlaybookHeal,
        is AutomationAction.TapAt -> true
        else -> false
    }

    /**
     * Wake word → AmitAI opens full-screen over the website. Without this, "read the
     * screen" read AmitAI itself and type_text filled a box inside AmitAI while
     * the model reported success. If AmitAI is in front, bring the previous app
     * back first; if there is none, say so instead of acting on ourselves.
     */
    private fun ensureExternalApp(
        ctx: Context,
        service: AmitAccessibilityService,
        action: AutomationAction,
        started: Long,
    ): AutomationResult? {
        if (foregroundPackage(service) != ctx.packageName) return null
        val target = lastExternalPackage
        val launch = if (target.isNotBlank()) ctx.packageManager.getLaunchIntentForPackage(target) else null
        if (launch == null) {
            return AutomationResult.failed(
                action.name,
                "AmitAI itself is in front, not the app or website the user means. " +
                    "Call open_app for that app (or ask which app), then try again.",
                "own_app_in_front",
                null,
                System.currentTimeMillis() - started,
            )
        }
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        try {
            ctx.startActivity(launch)
        } catch (_: Throwable) {
            return AutomationResult.failed(
                action.name,
                "Could not return to $target. Call open_app for it.",
                "return_failed",
                null,
                System.currentTimeMillis() - started,
            )
        }
        waitForPackage(service, target, 4_000)
        waitForIdle(service, 250, 1_200)
        if (foregroundPackage(service) == ctx.packageName) {
            return AutomationResult.failed(
                action.name,
                "AmitAI stayed in front. Call open_app for the app the user means.",
                "own_app_in_front",
                null,
                System.currentTimeMillis() - started,
            )
        }
        return null
    }

    /**
     * Runs whenever a window or its content changes while a session is active.
     * This is the "stop if an unexpected sensitive screen appears" rule: it is
     * enforced by the phone, not by the model remembering to check.
     */
    fun checkScreenSafety(service: AmitAccessibilityService, pkg: String) {
        if (!AutomationState.sessionActive) return
        // Only the window that actually has focus counts. Accessibility fires
        // events for the IME, nav bar and other system windows constantly;
        // treating every one of them as "a system screen appeared" made typing
        // impossible. A real permission dialog *is* the active root.
        val active = activeRootPackage(service) ?: pkg
        if (AutomationPolicy.isForbiddenPackage(active)) {
            safety.execute {
                blockSession(
                    service.applicationContext,
                    "A system or permission screen ($active) is in front. Android needs a human there, so " +
                        "automation stopped.",
                )
            }
            return
        }
        safety.execute {
            if (!AutomationState.sessionActive) return@execute
            val tree = AccessibilityNodeHelper.read(service) ?: return@execute
            val texts = tree.nodes.map { it.label }.filter { it.isNotBlank() }.take(120)
            val reason = AutomationPolicy.screenSensitivity(
                tree.packageName.ifBlank { pkg },
                texts,
                tree.hasPassword,
            ) ?: return@execute
            blockSession(service.applicationContext, reason)
        }
    }

    private fun blockSession(ctx: Context, reason: String) {
        if (!AutomationState.sessionActive && AutomationState.status == AutomationState.STATUS_BLOCKED) {
            return
        }
        cancelRequested = true
        answerConfirmationInternal(false)
        AutomationState.sessionActive = false
        AutomationState.status = AutomationState.STATUS_BLOCKED
        AutomationState.blockedReason = reason
        AutomationState.currentAction = ""
        AutomationState.emitState()
        AutomationEvents.error("sensitive_screen", reason)
        AutomationService.stop(ctx)
    }

    /* -------------------------------- helpers ------------------------------ */

    private fun unreadable(action: String, started: Long): AutomationResult =
        AutomationResult.blocked(
            action,
            "The screen could not be read. Android hides secure windows (banking apps, password " +
                "screens, some permission dialogs), and an app may block accessibility on purpose. " +
                "Do not guess — ask the user what is on screen.",
            "screen_not_readable",
            null,
            System.currentTimeMillis() - started,
        )

    private fun sensitiveBlocked(action: String, reason: String, started: Long): AutomationResult =
        AutomationResult.blocked(
            action,
            "Stopped: $reason. Automation never reads, types into or taps sensitive screens. " +
                "Hand the phone back to the user.",
            "sensitive_screen",
            JSONObject().put("reason", reason),
            System.currentTimeMillis() - started,
        )

    fun describeAction(action: AutomationAction): String = when (action) {
        is AutomationAction.OpenApp ->
            "Opening ${appLabelOrPackage(action.packageName)}"
        is AutomationAction.OpenUrl -> "Opening ${action.url.substringAfter("://").substringBefore('/').take(40)}"
        is AutomationAction.GetForegroundApp -> "Checking the foreground app"
        is AutomationAction.ListInstalledApps -> "Listing installed apps"
        is AutomationAction.GetScreenContent -> "Reading the screen"
        is AutomationAction.GetScreenText -> "Reading the full reply text"
        is AutomationAction.FindElement -> "Looking for an element"
        is AutomationAction.GetClickableElements -> "Listing clickable elements"
        is AutomationAction.TapElement -> "Tapping an element"
        is AutomationAction.SkipAd -> "Finding and verifying the Skip Ad control"
        is AutomationAction.TypeText -> "Typing ${action.text.length} characters"
        is AutomationAction.ScrollScreen -> "Scrolling ${action.direction}"
        is AutomationAction.PressBack -> "Going back"
        is AutomationAction.ListInputFields -> "Reading the form fields"
        is AutomationAction.FillFields -> "Filling ${action.entries.size} fields"
        is AutomationAction.TapAt -> "Tapping the screen at ${action.x}, ${action.y}"
        is AutomationAction.GetScreenMarks -> "Numbering the elements on screen"
        is AutomationAction.TapIndex -> "Tapping element ${action.index}"
        is AutomationAction.SystemButton -> "Pressing ${action.which}"
        is AutomationAction.PlaybookRecord -> if (action.start) "Recording a playbook" else "Saving the playbook"
        is AutomationAction.PlaybookReplay -> "Replaying a saved playbook"
        is AutomationAction.PlaybookHeal -> "Repairing one playbook step"
        is AutomationAction.PlaybookList -> "Listing playbooks"
        is AutomationAction.GetStatus -> "Checking automation status"
        is AutomationAction.Stop -> "Stopping automation"
        is AutomationAction.RequestConfirmation -> "Waiting for confirmation"
    }

    private fun appLabelOrPackage(pkg: String): String =
        pkg.substringAfterLast('.').replaceFirstChar { it.uppercase(Locale.ROOT) }

    fun appLabel(ctx: Context, pkg: String): String {
        if (pkg.isBlank()) return ""
        return try {
            val pm = ctx.packageManager
            val ai = if (Build.VERSION.SDK_INT >= 33) {
                pm.getApplicationInfo(pkg, PackageManager.ApplicationInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getApplicationInfo(pkg, 0)
            }
            ai.loadLabel(pm).toString()
        } catch (_: Throwable) {
            pkg
        }
    }

    /** Package of the window that really has focus, or null when unreadable. */
    private fun activeRootPackage(service: AmitAccessibilityService): String? {
        val root = service.activeRoot() ?: return null
        return try {
            root.packageName?.toString()?.ifBlank { null }
        } finally {
            AccessibilityNodeHelper.recycle(listOf(root))
        }
    }

    fun foregroundPackage(service: AmitAccessibilityService): String {        val root = service.rootInActiveWindow
        val pkg = try {
            root?.packageName?.toString() ?: ""
        } finally {
            AccessibilityNodeHelper.recycle(listOf(root))
        }
        if (pkg.isNotBlank()) return pkg
        return AutomationState.lastEventPackage
    }

    private fun readTree(service: AmitAccessibilityService): AccessibilityNodeHelper.Tree? {
        var attempt = 0
        while (attempt < 3) {
            val tree = AccessibilityNodeHelper.read(service)
            if (tree != null) return tree
            attempt++
            if (attempt < 3) settle(140)
        }
        return null
    }

    private fun snapshot(
        ctx: Context,
        tree: AccessibilityNodeHelper.Tree,
    ): AutomationState.ScreenSnapshot {
        val pkg = tree.packageName.ifBlank { AutomationState.currentPackage }
        val label = appLabel(ctx, pkg)
        val texts = tree.nodes.map { it.label }.filter { it.isNotBlank() }.take(160)
        val sensitive = AutomationPolicy.screenSensitivity(pkg, texts, tree.hasPassword)
        val snap = AutomationState.ScreenSnapshot(
            packageName = pkg,
            appLabel = label,
            digest = tree.digest,
            texts = texts,
            nodeCount = tree.nodeCount,
            clickableCount = AccessibilityNodeHelper.clickables(tree, 200).size,
            editableCount = AccessibilityNodeHelper.editableNodes(tree).size,
            sensitive = sensitive,
            capturedAt = System.currentTimeMillis(),
            windowTitle = tree.windowTitle,
        )
        AutomationState.screen = snap
        if (pkg.isNotBlank()) {
            AutomationState.currentPackage = pkg
            AutomationState.currentAppLabel = label
            AutomationState.persistLastPackage(ctx)
        }
        AutomationEvents.screen(snap)
        return snap
    }

    private fun matchNodes(
        tree: AccessibilityNodeHelper.Tree,
        text: String,
        desc: String,
        limit: Int,
    ): List<AccessibilityNodeHelper.UiNode> {
        val t = AccessibilityNodeHelper.norm(text)
        val d = AccessibilityNodeHelper.norm(desc)
        if (t.isEmpty() && d.isEmpty()) return emptyList()
        val scored = ArrayList<Pair<AccessibilityNodeHelper.UiNode, Int>>()
        for (n in tree.nodes) {
            if (!n.visible) continue
            val nt = AccessibilityNodeHelper.norm(n.text)
            val nd = AccessibilityNodeHelper.norm(n.description)
            val nh = AccessibilityNodeHelper.norm(n.hint)
            val nid = AccessibilityNodeHelper.norm(n.viewId.substringAfterLast('/'))
            var score = 0
            if (t.isNotEmpty()) {
                score += when {
                    nt == t -> 100
                    nt.startsWith(t) -> 86 - minOf(18, nt.length - t.length)
                    nt.contains(t) -> 62 - minOf(14, nt.length - t.length)
                    nh == t -> 60
                    nh.contains(t) -> 45
                    nid == t -> 88
                    nid.startsWith(t) -> 70 - minOf(14, nid.length - t.length)
                    nid.contains(t) -> 48 - minOf(12, nid.length - t.length)
                    else -> 0
                }
            }
            if (d.isNotEmpty()) {
                score += when {
                    nd == d -> 96
                    nd.startsWith(d) -> 86 - minOf(18, nd.length - d.length)
                    nd.contains(d) -> 58 - minOf(14, nd.length - d.length)
                    else -> 0
                }
            }
            if (score == 0) continue
            if (n.clickable) score += 12
            if (n.editable) score += 6
            scored.add(n to score)
        }
        return scored.sortedByDescending { it.second }.take(limit).map { it.first }
    }

    private fun waitForIdle(
        service: AmitAccessibilityService,
        quietMs: Long,
        maxMs: Long,
    ): Boolean {
        val deadline = System.currentTimeMillis() + maxMs
        var quietSince = System.currentTimeMillis()
        var lastVersion = AutomationState.contentVersion
        while (System.currentTimeMillis() < deadline) {
            if (cancelRequested) throw Stopped()
            if (AutomationState.contentVersion != lastVersion) {
                lastVersion = AutomationState.contentVersion
                quietSince = System.currentTimeMillis()
            }
            val quietFor = System.currentTimeMillis() - maxOf(quietSince, AutomationState.lastEventAt)
            if (quietFor >= quietMs) return true
            settle(80)
        }
        return false
    }

    private fun waitForPackage(
        service: AmitAccessibilityService,
        pkg: String,
        timeoutMs: Long,
    ): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (cancelRequested) throw Stopped()
            val seen = foregroundPackage(service)
            if (seen == pkg || seen.startsWith("$pkg.")) return true
            // Some launchers hand off through a trampoline activity; accept an
            // accessibility event from the target even when the root is null.
            if (AutomationState.lastEventPackage == pkg &&
                System.currentTimeMillis() - AutomationState.lastEventAt < 1_500
            ) return true
            settle(40)
        }
        return false
    }

    private fun settle(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (_: InterruptedException) {
            throw Stopped()
        }
        if (cancelRequested) throw Stopped()
    }

    private fun performGlobal(service: AmitAccessibilityService, action: Int): Boolean {
        var ok = false
        onMain {
            ok = service.performGlobalAction(action)
        }
        return ok
    }

    fun screenBounds(service: AmitAccessibilityService): Rect {
        // The REAL display size (status bar and navigation bar included). This is the
        // space that node bounds, screenshots and dispatchGesture all use. The service's
        // resources.displayMetrics can leave the navigation bar out, which made taps near
        // the bottom land in the wrong place or be refused as "outside the screen".
        try {
            val dm = android.util.DisplayMetrics()
            val dms = service.getSystemService(Context.DISPLAY_SERVICE) as android.hardware.display.DisplayManager
            val display = dms.getDisplay(android.view.Display.DEFAULT_DISPLAY)
            if (display != null) {
                @Suppress("DEPRECATION")
                display.getRealMetrics(dm)
                if (dm.widthPixels > 0 && dm.heightPixels > 0) return Rect(0, 0, dm.widthPixels, dm.heightPixels)
            }
        } catch (_: Throwable) {
        }
        val dm = service.resources.displayMetrics
        return Rect(0, 0, dm.widthPixels, dm.heightPixels)
    }

    /**
     * The model points at a picture, so its tap is often a few pixels off. When the point is
     * not inside any clickable element but a small clickable one is within ~16dp, move the tap
     * to the nearest point inside that element. Returns null when no snap is needed or safe.
     */
    private fun snapToClickable(
        service: AmitAccessibilityService,
        tree: AccessibilityNodeHelper.Tree?,
        x: Int,
        y: Int,
        screen: Rect,
    ): Pair<Pair<Int, Int>, String>? {
        if (tree == null) return null
        val density = service.resources.displayMetrics.density
        val usable = tree.nodes.filter {
            it.visible && it.enabled && !it.password && (it.clickable || it.editable) &&
                it.bounds.width() > 0 && it.bounds.height() > 0
        }
        // Already on a clickable or editable element: the tap is fine as it is.
        if (usable.any { it.bounds.contains(x, y) }) return null
        val reach = 16f * density
        val maxArea = screen.width().toLong() * screen.height().toLong() / 4
        var best: AccessibilityNodeHelper.UiNode? = null
        var bestDist = Float.MAX_VALUE
        for (n in usable) {
            val b = n.bounds
            if (b.width().toLong() * b.height().toLong() > maxArea) continue // big containers: never snap
            val dx = maxOf(b.left - x, 0, x - (b.right - 1)).toFloat()
            val dy = maxOf(b.top - y, 0, y - (b.bottom - 1)).toFloat()
            val d = Math.hypot(dx.toDouble(), dy.toDouble()).toFloat()
            if (d <= reach && d < bestDist) {
                best = n
                bestDist = d
            }
        }
        val n = best ?: return null
        val inset = minOf((4f * density).toInt(), n.bounds.width() / 2, n.bounds.height() / 2)
        val nx = x.coerceIn(n.bounds.left + inset, maxOf(n.bounds.left + inset, n.bounds.right - 1 - inset))
        val ny = y.coerceIn(n.bounds.top + inset, maxOf(n.bounds.top + inset, n.bounds.bottom - 1 - inset))
        return Pair(Pair(nx, ny), n.label)
    }

    private fun swipe(
        service: AmitAccessibilityService,
        bounds: Rect,
        direction: String,
    ): Boolean {
        if (bounds.width() <= 0 || bounds.height() <= 0) return false
        val cx = bounds.centerX()
        val cy = bounds.centerY()
        // Gestures are derived from the scrollable element's own bounds — never
        // from hard-coded screen coordinates — and only as a fallback when the
        // container refuses ACTION_SCROLL_*.
        val path = Path()
        when (direction) {
            "down" -> {
                path.moveTo(cx.toFloat(), (bounds.top + bounds.height() * 0.75f).toFloat())
                path.lineTo(cx.toFloat(), (bounds.top + bounds.height() * 0.25f).toFloat())
            }
            "up" -> {
                path.moveTo(cx.toFloat(), (bounds.top + bounds.height() * 0.25f).toFloat())
                path.lineTo(cx.toFloat(), (bounds.top + bounds.height() * 0.75f).toFloat())
            }
            "right" -> {
                path.moveTo((bounds.left + bounds.width() * 0.8f).toFloat(), cy.toFloat())
                path.lineTo((bounds.left + bounds.width() * 0.2f).toFloat(), cy.toFloat())
            }
            else -> {
                path.moveTo((bounds.left + bounds.width() * 0.2f).toFloat(), cy.toFloat())
                path.lineTo((bounds.left + bounds.width() * 0.8f).toFloat(), cy.toFloat())
            }
        }
        return gesture(service, path, 280)
    }

    private fun gesture(service: AmitAccessibilityService, path: Path, durationMs: Long): Boolean {
        val description = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, durationMs))
            .build()
        val done = CountDownLatch(1)
        var completed = false
        val callback = object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                completed = true
                done.countDown()
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                completed = false
                done.countDown()
            }
        }
        var dispatched = false
        onMain {
            dispatched = service.dispatchGesture(description, callback, null)
        }
        if (!dispatched) return false
        return try {
            done.await(durationMs + 1_500, TimeUnit.MILLISECONDS) && completed
        } catch (_: InterruptedException) {
            false
        }
    }

    private fun onMain(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
            try {
                block()
            } finally {
                latch.countDown()
            }
        }
        try {
            latch.await(3, TimeUnit.SECONDS)
        } catch (_: InterruptedException) {
        }
    }
}
