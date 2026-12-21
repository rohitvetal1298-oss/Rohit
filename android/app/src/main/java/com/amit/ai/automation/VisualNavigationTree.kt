package com.amit.ai.automation

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest

/**
 * Per-app navigation graph learned only while the user explicitly enables Teach Mode.
 * Screen records are graph nodes; parent_screen_id + entered_by are navigation edges.
 * Coordinates are normalized hints only and never authorize a tap.
 */
object VisualNavigationTree {
    private const val PREFS = "amit_visual_navigation_tree"
    private const val KEY_TREES = "app_trees"
    private const val KEY_TEACH = "teach_mode"
    private const val MAX_APPS = 30
    private const val MAX_SCREENS = 120
    private const val MAX_CONTROLS = 160
    private const val MAX_STORAGE_BYTES = 4 * 1024 * 1024

    fun startTeachMode(context: Context): JSONObject {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_TEACH, true).apply()
        return JSONObject().put("enabled", true).put("message", "Teach Mode is on. Capture the current screen, then connect child screens.")
    }

    fun stopTeachMode(context: Context): JSONObject {
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY_TEACH, false).apply()
        return JSONObject().put("enabled", false).put("message", "Teach Mode is off.")
    }

    fun isTeachMode(context: Context): Boolean =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY_TEACH, false)

    fun capture(context: Context, tree: AccessibilityNodeHelper.Tree, screenName: String,
        parentScreenId: String?, enteredBy: String?, screenWidth: Int, screenHeight: Int,
        appLabel: String): JSONObject {
        if (!isTeachMode(context)) return failure("teach_mode_off", "Start Teach Mode before capturing a screen.")
        val pkg = tree.packageName.trim()
        val name = VisualTreePolicy.sanitizeLabel(screenName)
        if (pkg.isBlank()) return failure("package_missing", "Could not identify the foreground app.")
        if (tree.digest.isBlank()) return failure("screen_identity_missing", "The screen could not be identified reliably.")
        if (!VisualTreePolicy.isValidScreenName(name)) return failure("invalid_screen_name", "Screen name must be 1 to 80 characters.")
        if (tree.hasPassword) return failure("sensitive_screen", "This screen contains a password field and was not saved.")
        if (screenWidth <= 0 || screenHeight <= 0) return failure("invalid_display", "Screen dimensions are unavailable.")
        val via = VisualTreePolicy.sanitizeLabel(enteredBy.orEmpty())
        if (parentScreenId != null && (!VisualTreePolicy.isValidTransitionLabel(via)))
            return failure("invalid_parent_edge", "A child screen needs the parent screen ID and the button/action used to open it.")

        val controls = JSONArray()
        tree.nodes.asSequence().filter { VisualTreePolicy.isCapturableNode(it.visible, it.clickable,
            it.enabled, it.editable, it.password, it.label) }.take(MAX_CONTROLS).forEach { node ->
            val label = VisualTreePolicy.sanitizeLabel(node.label)
            if (label.isNotBlank()) controls.put(JSONObject()
                .put("label", label).put("view_id", node.viewId.take(160)).put("class", node.className.take(80))
                .put("normalized_bounds", JSONObject()
                    .put("left", (node.bounds.left.toDouble()/screenWidth).coerceIn(0.0,1.0))
                    .put("top", (node.bounds.top.toDouble()/screenHeight).coerceIn(0.0,1.0))
                    .put("right", (node.bounds.right.toDouble()/screenWidth).coerceIn(0.0,1.0))
                    .put("bottom", (node.bounds.bottom.toDouble()/screenHeight).coerceIn(0.0,1.0)))
                .put("enabled", node.enabled).put("clickable", node.clickable))
        }

        // Same visual screen reached through different controls is a distinct graph node.
        val screenId = sha256("$pkg|${tree.digest}|${parentScreenId.orEmpty()}|${via.lowercase()}").take(24)
        synchronized(this) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val all = readTrees(prefs)
            var app: JSONObject? = null
            for (i in 0 until all.length()) {
                val candidate = all.optJSONObject(i) ?: continue
                if (candidate.optString("package") == pkg) app = candidate
            }
            if (app == null) {
                app = JSONObject().put("package", pkg).put("app_label", VisualTreePolicy.sanitizeLabel(appLabel))
                    .put("screens", JSONArray()).put("created_at", System.currentTimeMillis())
                all.put(app)
            }
            val screens = app.optJSONArray("screens") ?: JSONArray()
            if (parentScreenId != null && (0 until screens.length()).none { screens.optJSONObject(it)?.optString("screen_id") == parentScreenId })
                return failure("parent_not_found", "Parent screen is not saved in this app's tree.")

            val screen = JSONObject().put("screen_id", screenId).put("name", name)
                .put("window_title", VisualTreePolicy.sanitizeLabel(tree.windowTitle))
                .put("screen_digest", tree.digest)
                .put("parent_screen_id", parentScreenId ?: JSONObject.NULL).put("entered_by", via)
                .put("resolution", JSONObject().put("width", screenWidth).put("height", screenHeight))
                .put("controls", controls).put("control_count", controls.length())
                .put("captured_at", System.currentTimeMillis()).put("coordinates_are_hints_only", true)

            val next = JSONArray(); var replaced = false
            for (i in 0 until screens.length()) {
                val old = screens.optJSONObject(i) ?: continue
                if (old.optString("screen_id") == screenId) { next.put(screen); replaced = true }
                else next.put(old)
            }
            if (!replaced) next.put(screen)
            if (next.length() > MAX_SCREENS) return failure("tree_limit", "This app has reached $MAX_SCREENS saved screens.")
            app.put("screens", next)
            val boundedApps = JSONArray(); val start = maxOf(0, all.length()-MAX_APPS)
            for (i in start until all.length()) boundedApps.put(all.get(i))
            val serialized = boundedApps.toString()
            if (serialized.toByteArray(Charsets.UTF_8).size > MAX_STORAGE_BYTES) {
                return failure("tree_storage_limit", "Visual Navigation Tree storage limit reached; existing data was preserved.")
            }
            prefs.edit().putString(KEY_TREES, serialized).apply()
            return JSONObject().put("ok", true).put("screen_id", screenId).put("package", pkg)
                .put("screen_name", name).put("parent_screen_id", parentScreenId ?: JSONObject.NULL)
                .put("entered_by", via).put("controls_saved", controls.length()).put("tree", JSONObject(app.toString()))
        }
    }

    fun getTree(context: Context, packageName: String?): JSONObject {
        val trees = readTrees(context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE))
        if (!packageName.isNullOrBlank()) {
            for (i in 0 until trees.length()) {
                val app = trees.optJSONObject(i) ?: continue
                if (app.optString("package") == packageName) return JSONObject(app.toString())
            }
            return failure("tree_not_found", "No Visual Navigation Tree is saved for this app.")
        }
        return JSONObject().put("apps", trees).put("teach_mode", isTeachMode(context))
    }

    fun deleteTree(context: Context, packageName: String): Boolean {
        synchronized(this) {
            val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val old = readTrees(prefs); val next = JSONArray(); var removed = false
            for (i in 0 until old.length()) {
                val app = old.optJSONObject(i) ?: continue
                if (app.optString("package") == packageName) removed = true else next.put(app)
            }
            if (removed) prefs.edit().putString(KEY_TREES, next.toString()).apply()
            return removed
        }
    }

    private fun readTrees(prefs: android.content.SharedPreferences): JSONArray =
        runCatching { JSONArray(prefs.getString(KEY_TREES, "[]") ?: "[]") }.getOrDefault(JSONArray())
    private fun failure(code: String, message: String) = JSONObject().put("ok", false).put("error_code", code).put("message", message)
    private fun sha256(value: String): String = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
        .joinToString("") { "%02x".format(it) }
}
