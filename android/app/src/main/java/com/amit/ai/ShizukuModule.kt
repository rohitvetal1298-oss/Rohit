package com.amit.ai

import android.content.pm.PackageManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.delay
import android.graphics.Rect
import android.view.accessibility.AccessibilityNodeInfo

/** React Native bridge for Shizuku status, permission, and argv-based automation commands. */
class ShizukuModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun getName() = "AmitShizuku"

    override fun initialize() {
        super.initialize()
        ShizukuController.initialize()
    }

    override fun invalidate() {
        ioScope.cancel()
        ShizukuController.destroy()
        super.invalidate()
    }

    private fun isInstalled(): Boolean = try {
        ctx.packageManager.getPackageInfo("moe.shizuku.privileged.api", 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    } catch (_: Throwable) {
        false
    }

    private fun statusMap() = Arguments.createMap().apply {
        ShizukuController.refreshState()
        putBoolean("installed", isInstalled())
        putBoolean("binderAlive", ShizukuController.isBinderAlive())
        putBoolean("permissionGranted", ShizukuController.hasPermission())
        putBoolean("ready", ShizukuController.hasPermission())
        putString("engine", "shizuku")
    }

    @ReactMethod
    fun getStatus(promise: Promise) {
        try {
            promise.resolve(statusMap())
        } catch (t: Throwable) {
            promise.reject("shizuku_status", "Unable to read Shizuku status", t)
        }
    }

    @ReactMethod
    fun requestPermission(promise: Promise) {
        try {
            ShizukuController.refreshState()
            if (!isInstalled()) {
                promise.reject("shizuku_not_installed", "Shizuku app is not installed")
                return
            }
            if (!ShizukuController.isBinderAlive()) {
                promise.reject("shizuku_not_running", "Start Shizuku using Wireless Debugging, then try again")
                return
            }
            val accepted = ShizukuController.requestPermission { granted ->
                if (granted) promise.resolve(statusMap())
                else promise.reject("shizuku_permission_denied", "Shizuku permission was not granted")
            }
            if (!accepted) {
                promise.reject("shizuku_request_busy", "A Shizuku permission request is already pending or could not be started")
            }
        } catch (t: Throwable) {
            promise.reject("shizuku_permission", "Shizuku permission request failed", t)
        }
    }

    /** Read only the Accessibility settings needed by the safe toggle; does not modify system state. */
    @ReactMethod
    fun getAmitAccessibilityState(promise: Promise) {
        runAccessibilityToggle(promise, enable = null)
    }

    /** Add only AmitAI's own component, preserving every other enabled Accessibility service. */
    @ReactMethod
    fun enableAmitAccessibility(promise: Promise) {
        runAccessibilityToggle(promise, enable = true)
    }

    /** Remove only AmitAI's own component; disable the global switch only if no service remains. */
    @ReactMethod
    fun disableAmitAccessibility(promise: Promise) {
        runAccessibilityToggle(promise, enable = false)
    }

    private fun runAccessibilityToggle(promise: Promise, enable: Boolean?) {
        if (!ShizukuController.hasPermission()) {
            promise.reject("shizuku_not_ready", "Shizuku must be running and permission must be granted")
            return
        }
        ioScope.launch {
            try {
                val component = android.content.ComponentName(ctx, com.amit.ai.automation.AmitAccessibilityService::class.java).flattenToString()
                val currentRaw = readSecureSetting("enabled_accessibility_services")
                val globalEnabled = readSecureSetting("accessibility_enabled").trim() == "1"
                val change = when (enable) {
                    true -> AmitAccessibilityTogglePolicy.enable(currentRaw, component)
                    false -> AmitAccessibilityTogglePolicy.disable(currentRaw, component)
                    null -> AmitAccessibilityTogglePolicy.Change(AmitAccessibilityTogglePolicy.parse(currentRaw), false)
                }

                if (enable == true && change.changed) {
                    writeSecureSetting("enabled_accessibility_services", change.services.joinToString(":"))
                }
                if (enable == true && !globalEnabled) {
                    writeSecureSetting("accessibility_enabled", "1")
                }
                if (enable == false && change.changed) {
                    writeSecureSetting("enabled_accessibility_services", change.services.joinToString(":"))
                }
                if (enable == false && change.services.isEmpty() && globalEnabled) {
                    writeSecureSetting("accessibility_enabled", "0")
                }

                val finalServices = if (enable == null) change.services else AmitAccessibilityTogglePolicy.parse(readSecureSetting("enabled_accessibility_services"))
                val finalGlobal = if (enable == null) globalEnabled else readSecureSetting("accessibility_enabled").trim() == "1"
                val ownEnabled = AmitAccessibilityTogglePolicy.contains(finalServices, component)
                val result = Arguments.createMap().apply {
                    putBoolean("globalEnabled", finalGlobal)
                    putBoolean("amitServiceEnabled", ownEnabled)
                    putBoolean("changed", change.changed || (enable == true && !globalEnabled) || (enable == false && change.services.isEmpty() && globalEnabled))
                    putArray("enabledServices", Arguments.fromList(finalServices))
                    putString("component", component)
                }
                promise.resolve(result)
            } catch (t: Throwable) {
                promise.reject("accessibility_toggle_failed", t.message ?: "Unable to update Accessibility settings", t)
            }
        }
    }

    private fun readSecureSetting(key: String): String {
        val result = ShizukuController.execute(arrayOf("settings", "get", "secure", key), 5_000L)
        if (!result.getBoolean("success", false)) throw IllegalStateException(result.getString("error") ?: "Unable to read $key")
        return result.getString("output", "").trim()
    }

    private fun writeSecureSetting(key: String, value: String) {
        // Empty argv entries are intentionally rejected by the shell service; delete the key instead.
        val argv = if (value.isEmpty()) arrayOf("settings", "delete", "secure", key)
                   else arrayOf("settings", "put", "secure", key, value)
        val result = ShizukuController.execute(argv, 5_000L)
        if (!result.getBoolean("success", false)) throw IllegalStateException(result.getString("error") ?: "Unable to write $key")
    }

    /** Read visible text for one explicit request; the dedicated service is enabled only for this task. */
    @ReactMethod
    fun readScreen(promise: Promise) = runScreenReaderRequest("ReadScreen", null, promise)

    /** Find visible nodes whose text or content description contains the supplied query. */
    @ReactMethod
    fun findText(query: String, promise: Promise) {
        if (query.isBlank() || query.length > 200) {
            promise.reject("screen_reader_invalid_query", "Search text must contain 1–200 characters")
            return
        }
        runScreenReaderRequest("FindText", query, promise)
    }

    private fun runScreenReaderRequest(kind: String, query: String?, promise: Promise) {
        if (!ShizukuController.hasPermission()) {
            promise.reject("shizuku_not_ready", "Shizuku must be running and permission must be granted")
            return
        }
        val task = ScreenReaderRequestGate.Task(System.nanoTime(), kind, query)
        if (!ScreenReaderRequestGate.begin(task)) {
            promise.reject("screen_reader_busy", "Another screen-reading task is already pending")
            return
        }
        val taskJob = ioScope.launch {
            var wasEnabled = false
            var result: com.facebook.react.bridge.WritableMap? = null
            var failure: Throwable? = null
            var component = ""
            try {
                component = android.content.ComponentName(
                    ctx, com.amit.ai.automation.ScreenReaderAccessibilityService::class.java
                ).flattenToString()
                val before = AmitAccessibilityTogglePolicy.parse(readSecureSetting("enabled_accessibility_services"))
                wasEnabled = AmitAccessibilityTogglePolicy.contains(before, component)
                if (!wasEnabled) setScreenReaderEnabled(component, true)

                var root: AccessibilityNodeInfo? = null
                repeat(8) {
                    if (root == null) root = com.amit.ai.automation.ScreenReaderAccessibilityService.current()?.activeRoot()
                    if (root == null) delay(250)
                }
                val activeRoot = root ?: throw IllegalStateException("Active screen is not available")
                val items = try { collectVisibleNodes(activeRoot, query) } finally { activeRoot.recycle() }
                result = Arguments.createMap().apply {
                    putString("task", kind)
                    putString("query", query)
                    putArray("items", Arguments.fromList(items))
                    putInt("count", items.size)
                }
            } catch (cancelled: CancellationException) {
                failure = cancelled
            } catch (t: Throwable) {
                failure = t
            } finally {
                // Clear the single-task gate and restore service state before invoking JS.
                if (!wasEnabled && component.isNotEmpty()) {
                    try { setScreenReaderEnabled(component, false) }
                    catch (cleanup: Throwable) { if (failure == null) failure = cleanup }
                }
                ScreenReaderRequestGate.clear(task)
            }
            val error = failure
            if (error != null) {
                if (error is CancellationException) promise.reject("screen_reader_cancelled", "Screen-reading request was cancelled", error)
                else promise.reject("screen_reader_failed", error.message ?: "Unable to read the active screen", error)
            } else {
                promise.resolve(result)
            }
        }
        // If the module is invalidated before the coroutine starts, its body/finally may never run.
        // Clear the process-wide gate on every completion path so future requests are not wedged.
        taskJob.invokeOnCompletion { ScreenReaderRequestGate.clear(task) }
    }

    private fun setScreenReaderEnabled(component: String, enabled: Boolean) {
        val raw = readSecureSetting("enabled_accessibility_services")
        val change = if (enabled) AmitAccessibilityTogglePolicy.enable(raw, component)
                     else AmitAccessibilityTogglePolicy.disable(raw, component)
        if (change.changed) {
            writeSecureSetting("enabled_accessibility_services", change.services.joinToString(":"))
        }
        val globalEnabled = readSecureSetting("accessibility_enabled").trim() == "1"
        if (enabled && !globalEnabled) writeSecureSetting("accessibility_enabled", "1")
        if (!enabled && change.services.isEmpty() && globalEnabled) {
            writeSecureSetting("accessibility_enabled", "0")
        }
    }

    private fun collectVisibleNodes(root: AccessibilityNodeInfo, query: String?): List<com.facebook.react.bridge.WritableMap> {
        val output = mutableListOf<com.facebook.react.bridge.WritableMap>()
        val stack = java.util.ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        stack.add(root to 0)
        val needle = query?.trim()?.lowercase()
        while (stack.isNotEmpty() && output.size < 500) {
            val (node, depth) = stack.removeLast()
            try {
                val rawText = node.text?.toString()?.trim().orEmpty()
                val rawDescription = node.contentDescription?.toString()?.trim().orEmpty()
                // Never expose editable/password contents. Also redact PII and sensitive labels
                // using the same policy already used by the existing visual-navigation engine.
                val safeText = com.amit.ai.automation.VisualTreePolicy.safeVisibleText(
                    rawText, editable = node.isEditable, password = node.isPassword
                )
                val safeDescription = com.amit.ai.automation.VisualTreePolicy.safeVisibleText(
                    rawDescription, editable = node.isEditable, password = node.isPassword
                )
                val candidate = safeText.ifBlank { safeDescription }
                if (candidate.isNotEmpty() && (needle == null || candidate.contains(needle, ignoreCase = true))) {
                    // Many Android controls expose the label on a non-clickable TextView
                    // nested inside a clickable Button/row. Resolve the nearest clickable
                    // ancestor so the later Shizuku tap targets the actual control.
                    val clickableBounds = nearestClickableBounds(node)
                    val targetBounds = clickableBounds ?: Rect().also { node.getBoundsInScreen(it) }
                    output.add(Arguments.createMap().apply {
                        putString("text", candidate.take(200))
                        putString("viewId", node.viewIdResourceName)
                        putString("className", node.className?.toString())
                        putBoolean("clickable", clickableBounds != null)
                        putInt("left", targetBounds.left); putInt("top", targetBounds.top)
                        putInt("right", targetBounds.right); putInt("bottom", targetBounds.bottom)
                        putInt("depth", depth)
                    })
                }
                if (depth < 30) {
                    for (index in 0 until node.childCount) {
                        val child = node.getChild(index) ?: continue
                        stack.add(child to depth + 1)
                    }
                }
            } finally {
                if (node !== root) node.recycle()
            }
        }
        // If the traversal hits its cap, recycle any nodes not yet visited.
        while (stack.isNotEmpty()) stack.removeLast().first.recycle()
        return output
    }

    /** Return bounds for the nearest clickable node (self or ancestor), recycling parent copies. */
    private fun nearestClickableBounds(node: AccessibilityNodeInfo): Rect? {
        if (node.isClickable && node.isEnabled) {
            return Rect().also { node.getBoundsInScreen(it) }.takeIf { !it.isEmpty }
        }
        var parent: AccessibilityNodeInfo? = node.parent
        var hops = 0
        while (parent != null && hops < 8) {
            val current = parent
            val next = try {
                if (current.isClickable && current.isEnabled) {
                    val bounds = Rect().also { current.getBoundsInScreen(it) }
                    if (!bounds.isEmpty) return bounds
                }
                current.parent
            } finally {
                current.recycle()
            }
            parent = next
            hops++
        }
        return null
    }

    /**
     * Hybrid orchestration: verify Shizuku, temporarily enable the dedicated reader,
     * locate a clickable text node, always restore reader state, then tap through Shizuku.
     * This deliberately never uses Accessibility ACTION_CLICK for execution.
     */
    @ReactMethod
    fun findAndTap(query: String, promise: Promise) {
        if (query.isBlank() || query.length > 200) {
            promise.reject("hybrid_invalid_query", "Search text must contain 1–200 characters")
            return
        }
        if (!ShizukuController.hasPermission()) {
            promise.reject("shizuku_not_ready", "Start Shizuku and grant AmitAI permission before hybrid automation")
            return
        }
        val task = ScreenReaderRequestGate.Task(System.nanoTime(), "FindTextAndTap", query)
        if (!ScreenReaderRequestGate.begin(task)) {
            promise.reject("hybrid_busy", "Another screen-reading task is already pending")
            return
        }
        val taskJob = ioScope.launch {
            var component = ""
            var readerWasEnabled = false
            var failure: Throwable? = null
            var response: com.facebook.react.bridge.WritableMap? = null
            try {
                // Guard again immediately before any privileged operation.
                if (!ShizukuController.hasPermission()) throw IllegalStateException("Shizuku permission is no longer available")
                component = android.content.ComponentName(
                    ctx, com.amit.ai.automation.ScreenReaderAccessibilityService::class.java
                ).flattenToString()
                val before = AmitAccessibilityTogglePolicy.parse(readSecureSetting("enabled_accessibility_services"))
                readerWasEnabled = AmitAccessibilityTogglePolicy.contains(before, component)
                if (!readerWasEnabled) setScreenReaderEnabled(component, true)

                var root: AccessibilityNodeInfo? = null
                repeat(12) {
                    if (root == null) root = com.amit.ai.automation.ScreenReaderAccessibilityService.current()?.activeRoot()
                    if (root == null) delay(250)
                }
                val activeRoot = root ?: throw IllegalStateException("Screen Reader did not connect; active screen is unavailable")
                val matches = try { collectVisibleNodes(activeRoot, query) } finally { activeRoot.recycle() }
                val target = matches.firstOrNull { item ->
                    item.getBoolean("clickable") && item.getInt("right") > item.getInt("left") && item.getInt("bottom") > item.getInt("top")
                } ?: throw IllegalStateException("No clickable visible element matched: $query")

                // Restore Accessibility before performing the Shizuku tap, as required by the hybrid flow.
                if (!readerWasEnabled) {
                    setScreenReaderEnabled(component, false)
                    component = ""
                }

                if (!ShizukuController.hasPermission()) throw IllegalStateException("Shizuku permission was lost before tap execution")
                val x = (target.getInt("left") + target.getInt("right")) / 2
                val y = (target.getInt("top") + target.getInt("bottom")) / 2
                val tapResult = ShizukuController.execute(arrayOf("input", "tap", x.toString(), y.toString()), 5_000L)
                if (!tapResult.getBoolean("success", false)) {
                    throw IllegalStateException(tapResult.getString("error")?.takeIf { it.isNotBlank() } ?: "Shizuku tap failed (exit ${tapResult.getInt("exitCode")})")
                }
                response = Arguments.createMap().apply {
                    putBoolean("success", true)
                    putString("query", query)
                    putString("matchedText", target.getString("text"))
                    putInt("x", x); putInt("y", y)
                    putString("execution", "shizuku_input_tap")
                    putBoolean("accessibilityRestored", !readerWasEnabled)
                    putInt("exitCode", tapResult.getInt("exitCode"))
                }
            } catch (cancelled: CancellationException) {
                failure = cancelled
            } catch (t: Throwable) {
                failure = t
            } finally {
                // Best-effort cleanup on every path; never disable a service that was enabled before this task.
                if (!readerWasEnabled && component.isNotEmpty()) {
                    try { setScreenReaderEnabled(component, false) }
                    catch (cleanup: Throwable) { if (failure == null) failure = cleanup }
                }
                ScreenReaderRequestGate.clear(task)
            }
            val error = failure
            if (error != null) {
                if (error is CancellationException) promise.reject("hybrid_cancelled", "Hybrid automation was cancelled", error)
                else promise.reject("hybrid_failed", error.message ?: "Hybrid automation failed", error)
            } else {
                promise.resolve(response)
            }
        }
        // Also covers cancellation before the coroutine body begins.
        taskJob.invokeOnCompletion { ScreenReaderRequestGate.clear(task) }
    }

    /** Execute a command as an argument array. Shell interpreters and non-allowlisted binaries are rejected remotely. */
    @ReactMethod
    fun runCommand(argv: ReadableArray, timeoutMs: Double, promise: Promise) {
        val args = try {
            (0 until argv.size()).map { index ->
                argv.getString(index) ?: throw IllegalArgumentException("Command argument $index is null")
            }
        } catch (t: Throwable) {
            promise.reject("shizuku_invalid_args", "Command arguments must be strings", t)
            return
        }
        executeCommand(args, timeoutMs.toLong().coerceIn(250L, 30_000L), promise)
    }

    @ReactMethod
    fun tap(x: Double, y: Double, promise: Promise) {
        if (!x.isFinite() || !y.isFinite() || x < 0 || y < 0 || x > 20_000 || y > 20_000) {
            promise.reject("shizuku_invalid_coordinates", "Tap coordinates are outside the accepted range")
            return
        }
        executeCommand(listOf("input", "tap", x.toInt().toString(), y.toInt().toString()), 5_000L, promise)
    }

    @ReactMethod
    fun swipe(x1: Double, y1: Double, x2: Double, y2: Double, durationMs: Double, promise: Promise) {
        val points = listOf(x1, y1, x2, y2)
        if (points.any { !it.isFinite() || it < 0 || it > 20_000 }) {
            promise.reject("shizuku_invalid_coordinates", "Swipe coordinates are outside the accepted range")
            return
        }
        val duration = durationMs.toLong().coerceIn(1L, 10_000L)
        executeCommand(
            listOf("input", "swipe", x1.toInt().toString(), y1.toInt().toString(), x2.toInt().toString(), y2.toInt().toString(), duration.toString()),
            duration + 5_000L,
            promise,
        )
    }

    @ReactMethod
    fun keyEvent(keyCode: Double, promise: Promise) {
        if (!keyCode.isFinite() || keyCode < 0 || keyCode > 288 || keyCode % 1.0 != 0.0) {
            promise.reject("shizuku_invalid_keycode", "Android key code must be an integer between 0 and 288")
            return
        }
        executeCommand(listOf("input", "keyevent", keyCode.toInt().toString()), 5_000L, promise)
    }

    @ReactMethod
    fun launchApp(packageName: String, promise: Promise) {
        if (!PACKAGE_NAME.matches(packageName)) {
            promise.reject("shizuku_invalid_package", "Invalid Android package name")
            return
        }
        executeCommand(listOf("monkey", "-p", packageName, "-c", "android.intent.category.LAUNCHER", "1"), 8_000L, promise)
    }

    @ReactMethod
    fun forceStop(packageName: String, promise: Promise) {
        if (!PACKAGE_NAME.matches(packageName)) {
            promise.reject("shizuku_invalid_package", "Invalid Android package name")
            return
        }
        executeCommand(listOf("am", "force-stop", packageName), 5_000L, promise)
    }

    @ReactMethod
    fun typeText(text: String, promise: Promise) {
        if (text.length > 2_000 || text.contains('\u0000')) {
            promise.reject("shizuku_invalid_text", "Text is too long or contains invalid characters")
            return
        }
        // Android's input tool uses %s as its space marker. Percent is encoded first.
        val encoded = text.replace("%", "%25").replace(" ", "%s")
        executeCommand(listOf("input", "text", encoded), 8_000L, promise)
    }

    private fun executeCommand(args: List<String>, timeoutMs: Long, promise: Promise) {
        if (args.isEmpty()) {
            promise.reject("shizuku_invalid_args", "Command cannot be empty")
            return
        }
        if (!ShizukuController.hasPermission()) {
            promise.reject("shizuku_not_ready", "Shizuku must be running and permission must be granted")
            return
        }
        ioScope.launch {
            try {
                val bundle = ShizukuController.execute(args.toTypedArray(), timeoutMs)
                val response = Arguments.createMap().apply {
                    putString("output", bundle.getString("output", ""))
                    putString("error", bundle.getString("error", ""))
                    putInt("exitCode", bundle.getInt("exitCode", -1))
                    putBoolean("success", bundle.getBoolean("success", false))
                    putBoolean("timedOut", bundle.getBoolean("timedOut", false))
                    putArray("command", Arguments.fromList(args))
                }
                promise.resolve(response)
            } catch (cancelled: CancellationException) {
                promise.reject("shizuku_cancelled", "Shizuku command was cancelled", cancelled)
            } catch (t: Throwable) {
                promise.reject("shizuku_execution", t.message ?: "Shizuku command failed", t)
            }
        }
    }

    companion object {
        private val PACKAGE_NAME = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+$")
    }
}
