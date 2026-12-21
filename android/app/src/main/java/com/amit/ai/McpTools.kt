package com.amit.ai

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/** Tools AmitAI exposes to the opencode agent over MCP (all local). */
object McpTools {

    private fun tool(name: String, desc: String, props: JSONObject, required: JSONArray) =
        JSONObject()
            .put("name", name)
            .put("description", desc)
            .put(
                "inputSchema",
                JSONObject()
                    .put("type", "object")
                    .put("properties", props)
                    .put("required", required),
            )

    fun list(): JSONArray {
        val text = JSONObject().put("type", "string")
        val out = JSONArray()
        out.put(tool("remember", "Save a durable note on the user's phone (the user said 'remember …').", JSONObject().put("text", text), JSONArray().put("text")))
        out.put(tool("recall", "Search notes saved on this phone. Empty query = recent notes.", JSONObject().put("query", text), JSONArray()))
        out.put(tool("search_chats", "Search the user's earlier प्रथम conversations.", JSONObject().put("query", text), JSONArray().put("query")))
        out.put(tool("get_weather", "Current weather for a city (Open-Meteo, no key).", JSONObject().put("query", text), JSONArray().put("query")))
        out.put(tool("get_time", "Current date and time. Optional IANA timezone like Asia/Kolkata.", JSONObject().put("timezone", text), JSONArray()))
        out.put(
            tool(
                "automation_status",
                "Action Mode: is accessibility granted/bound, what is running, how many actions completed.",
                JSONObject(),
                JSONArray(),
            ),
        )
        out.put(
            tool(
                "open_app",
                "Action Mode: open an installed app by package name, wait until it is in the foreground, return the screen.",
                JSONObject().put("package_name", text).put("uri", text),
                JSONArray().put("package_name"),
            ),
        )
        out.put(tool("foreground_app", "Action Mode: which app is in front, and whether its window is readable.", JSONObject(), JSONArray()))
        out.put(tool("screen_content", "Action Mode: read the visible text and interactive elements of the current screen.", JSONObject(), JSONArray()))
        out.put(
            tool(
                "skip_ad",
                "Action Mode: dismiss the current advertisement only. The app independently verifies ad context, finds one exact enabled Skip control, taps it, and verifies the ad UI disappeared. It NEVER substitutes Back. If evidence is ambiguous, it stops without tapping.",
                JSONObject(),
                JSONArray(),
            ),
        )
        out.put(
            tool(
                "tap_element",
                "Action Mode: tap an element by exact visible text or content description. For Skip Ad, read the screen and tap only the uniquely identified ad-specific Skip control; never substitute Back. A Skip-like control requires independent advertisement context.",
                JSONObject().put("text", text).put("content_description", text),
                JSONArray(),
            ),
        )
        out.put(
            tool(
                "type_text",
                "Action Mode: type into the focused text field (never passwords/OTPs).",
                JSONObject().put("text", text).put("submit", JSONObject().put("type", "boolean")),
                JSONArray().put("text"),
            ),
        )
        out.put(
            tool(
                "scroll_screen",
                "Action Mode: scroll up/down/left/right and report whether the screen changed.",
                JSONObject().put("direction", text),
                JSONArray(),
            ),
        )
        out.put(tool("press_back", "Action Mode: press the system Back button for an explicit navigation-back request only. NEVER use this for Skip Ad or to dismiss an advertisement; read screen_content and use tap_element on the uniquely identified ad-specific Skip control. The app blocks Back while ad/Skip UI is visible.", JSONObject(), JSONArray()))
        out.put(tool("start_visual_teach_mode", "Enable explicit Visual Teach Mode for learning an app-specific screen navigation tree. It never taps.", JSONObject(), JSONArray()))
        out.put(tool("capture_visual_screen", "Capture the current readable screen into its app tree. Root: screen_name only. Child: include parent_screen_id and entered_by. Editable values are never stored; password screens are refused.", JSONObject().put("screen_name", text).put("parent_screen_id", text).put("entered_by", text), JSONArray().put("screen_name")))
        out.put(tool("get_visual_navigation_tree", "Read one app's Visual Navigation Tree by package_name, or all trees if omitted.", JSONObject().put("package_name", text), JSONArray()))
        out.put(tool("stop_visual_teach_mode", "Disable Visual Teach Mode without deleting saved app trees.", JSONObject(), JSONArray()))
        out.put(tool("delete_visual_navigation_tree", "Delete one app tree only when explicitly requested by the user.", JSONObject().put("package_name", text), JSONArray().put("package_name")))
        out.put(tool("stop_automation", "Action Mode: stop automation immediately.", JSONObject(), JSONArray()))
        return out
    }

    private fun startVisualTeachMode(ctx: Context): String {
        if (!com.amit.ai.automation.AmitAccessibilityService.isConnected()) {
            return JSONObject().put("ok", false).put("error_code", "permission_missing")
                .put("message", "Enable AmitAI Accessibility before Teach Mode.").toString()
        }
        return com.amit.ai.automation.VisualNavigationTree.startTeachMode(ctx).toString()
    }

    private fun captureVisualScreen(ctx: Context, args: JSONObject): String {
        if (!com.amit.ai.automation.AmitAccessibilityService.isConnected()) {
            return JSONObject().put("ok", false).put("error_code", "permission_missing")
                .put("message", "Accessibility service is not connected.").toString()
        }
        val service = com.amit.ai.automation.AmitAccessibilityService.current()
            ?: return JSONObject().put("ok", false).put("error_code", "permission_missing").toString()
        val tree = com.amit.ai.automation.AccessibilityNodeHelper.read(service)
            ?: return JSONObject().put("ok", false).put("error_code", "screen_unreadable")
                .put("message", "Current screen is not readable; nothing was saved.").toString()
        val metrics = ctx.resources.displayMetrics
        val label = try {
            val info = ctx.packageManager.getApplicationInfo(tree.packageName, 0)
            ctx.packageManager.getApplicationLabel(info).toString()
        } catch (_: Throwable) { tree.packageName }
        return com.amit.ai.automation.VisualNavigationTree.capture(ctx, tree,
            args.optString("screen_name"), args.optString("parent_screen_id").ifBlank { null },
            args.optString("entered_by").ifBlank { null }, metrics.widthPixels, metrics.heightPixels, label).toString()
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("amitai", Context.MODE_PRIVATE)
    private const val NOTES = "amitai:memory:v1"
    private fun fold(s: String) = s.lowercase().replace(Regex("[^a-z0-9]+"), "")

    fun call(ctx: Context, name: String, args: JSONObject): String = when (name) {
        "remember" -> remember(ctx, args.optString("text"))
        "recall" -> recall(ctx, args.optString("query"))
        "search_chats" -> searchChats(ctx, args.optString("query"))
        "get_weather" -> weather(args.optString("query"))
        "get_time" -> clock(args.optString("timezone"))
        // Action Mode (needs the accessibility service + Action Mode on).
        "automation_status" -> automation(ctx, com.amit.ai.automation.AutomationAction.GetStatus)
        "open_app" -> automation(
            ctx,
            com.amit.ai.automation.AutomationAction.OpenApp(
                args.optString("package_name"),
                args.optString("uri").ifBlank { null },
            ),
        )
        "foreground_app" -> automation(ctx, com.amit.ai.automation.AutomationAction.GetForegroundApp)
        "screen_content" -> automation(ctx, com.amit.ai.automation.AutomationAction.GetScreenContent())
        "skip_ad" -> automation(ctx, com.amit.ai.automation.AutomationAction.SkipAd)
        "tap_element" -> automation(
            ctx,
            com.amit.ai.automation.AutomationAction.TapElement(
                args.optString("text").ifBlank { null },
                args.optString("content_description").ifBlank { null },
            ),
        )
        "type_text" -> automation(
            ctx,
            com.amit.ai.automation.AutomationAction.TypeText(args.optString("text"), args.optBoolean("submit", false)),
        )
        "scroll_screen" -> automation(
            ctx,
            com.amit.ai.automation.AutomationAction.ScrollScreen(args.optString("direction", "down")),
        )
        "press_back" -> automation(ctx, com.amit.ai.automation.AutomationAction.PressBack)
        "start_visual_teach_mode" -> startVisualTeachMode(ctx)
        "capture_visual_screen" -> captureVisualScreen(ctx, args)
        "get_visual_navigation_tree" -> com.amit.ai.automation.VisualNavigationTree.getTree(ctx, args.optString("package_name").ifBlank { null }).toString()
        "stop_visual_teach_mode" -> com.amit.ai.automation.VisualNavigationTree.stopTeachMode(ctx).toString()
        "delete_visual_navigation_tree" -> JSONObject().put("deleted", com.amit.ai.automation.VisualNavigationTree.deleteTree(ctx, args.optString("package_name"))).toString()
        "stop_automation" -> automation(ctx, com.amit.ai.automation.AutomationAction.Stop)
        else -> throw IllegalArgumentException("unknown tool $name")
    }

    /**
     * Runs one automation action synchronously for an MCP caller.
     *
     * The engine is async by design (it has to wait for the screen), so this
     * bridges with a latch. Each MCP connection already has its own thread, so
     * blocking here cannot stall the app or another caller.
     */
    private fun automation(
        ctx: Context,
        action: com.amit.ai.automation.AutomationAction,
    ): String {
        val latch = java.util.concurrent.CountDownLatch(1)
        val out = java.util.concurrent.atomic.AtomicReference("")
        com.amit.ai.automation.AutomationManager.submit(ctx.applicationContext, action) { json ->
            out.set(json)
            latch.countDown()
        }
        latch.await(200, java.util.concurrent.TimeUnit.SECONDS)
        return out.get().ifBlank { "{\"status\":\"timeout\",\"ok\":false,\"message\":\"no reply from the engine\"}" }
    }

    private fun notes(ctx: Context): JSONArray {
        val raw = prefs(ctx).getString(NOTES, null) ?: return JSONArray()
        return try { JSONArray(raw) } catch (_: Throwable) { JSONArray() }
    }

    private fun remember(ctx: Context, text: String): String {
        val clean = text.replace(Regex("\\s+"), " ").trim()
        if (clean.length < 3) throw IllegalArgumentException("nothing to remember")
        val arr = notes(ctx)
        val key = fold(clean)
        val now = System.currentTimeMillis()
        for (i in 0 until arr.length()) {
            val n = arr.optJSONObject(i) ?: continue
            if (fold(n.optString("text")) == key) {
                n.put("updatedAt", now)
                prefs(ctx).edit().putString(NOTES, arr.toString()).commit()
                return "Saved to memory: ${n.optString("text")}"
            }
        }
        arr.put(
            JSONObject().put("id", UUID.randomUUID().toString().take(10))
                .put("text", clean).put("createdAt", now).put("updatedAt", now),
        )
        prefs(ctx).edit().putString(NOTES, arr.toString()).commit()
        return "Saved to memory: $clean"
    }

    private fun recall(ctx: Context, query: String): String {
        val arr = notes(ctx)
        val words = query.lowercase().split(Regex("[^a-z0-9]+")).filter { it.length > 2 }
        val hits = mutableListOf<Pair<Int, String>>()
        for (i in 0 until arr.length()) {
            val n = arr.optJSONObject(i) ?: continue
            val text = n.optString("text")
            val hay = fold(text)
            var score = 0
            for (w in words) if (hay.contains(fold(w))) score++
            if (words.isEmpty() || score > 0) hits.add(score to text)
        }
        if (hits.isEmpty()) return "No saved memory matched \"$query\"."
        return hits.sortedByDescending { it.first }.take(8).joinToString("\n") { "- ${it.second}" }
    }

    private fun conversations(ctx: Context): JSONArray {
        prefs(ctx).getString("amitai:conversations:v1", null)?.let {
            try { return JSONArray(it) } catch (_: Throwable) {}
        }
        val dirs = listOfNotNull(
            java.io.File(ctx.getExternalFilesDir(null), "AmitAI"),
            java.io.File("/storage/emulated/0/AmitAI"),
        )
        for (d in dirs) {
            val f = java.io.File(d, "conversations.json")
            if (f.exists()) try { return JSONArray(f.readText()) } catch (_: Throwable) {}
        }
        return JSONArray()
    }

    private fun searchChats(ctx: Context, query: String): String {
        val words = query.lowercase().split(Regex("[^a-z0-9]+")).filter { it.length > 2 }
        if (words.isEmpty()) return "Give me a word to search for."
        val hits = mutableListOf<Triple<Int, String, String>>()
        val arr = conversations(ctx)
        for (i in 0 until arr.length()) {
            val c = arr.optJSONObject(i) ?: continue
            val title = c.optString("title")
            val msgs = c.optJSONArray("messages") ?: continue
            for (j in 0 until msgs.length()) {
                val m = msgs.optJSONObject(j) ?: continue
                val text = m.optString("content")
                if (text.length < 6) continue
                val hay = fold(text)
                var score = 0
                for (w in words) if (hay.contains(fold(w))) score++
                if (score > 0) {
                    hits.add(Triple(score, title, text.replace(Regex("\\s+"), " ").take(300)))
                }
            }
        }
        if (hits.isEmpty()) return "No earlier conversation matched \"$query\"."
        return hits.sortedByDescending { it.first }.take(6)
            .joinToString("\n") { "- [${it.second}] ${it.third}" }
    }

    private fun getJson(url: String): JSONObject {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 8000
            readTimeout = 8000
            setRequestProperty("User-Agent", "AmitAI/3.9")
        }
        return conn.inputStream.bufferedReader().use { JSONObject(it.readText()) }
    }

    private fun weather(query: String): String {
        if (query.isBlank()) throw IllegalArgumentException("weather needs a place name")
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val geo = getJson("https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=$q")
        val place = geo.optJSONArray("results")?.optJSONObject(0)
            ?: return "No place called \"$query\"."
        val name = place.optString("name") + ", " + place.optString("country")
        val lat = place.optDouble("latitude")
        val lon = place.optDouble("longitude")
        val w = getJson(
            "https://api.open-meteo.com/v1/forecast?current=temperature_2m,relative_humidity_2m," +
                "apparent_temperature,weather_code,wind_speed_10m&latitude=$lat&longitude=$lon",
        )
        val cur = w.optJSONObject("current") ?: return "Weather unavailable for $name."
        return "$name: ${cur.optDouble("temperature_2m")}°C " +
            "(feels ${cur.optDouble("apparent_temperature")}°C), humidity " +
            "${cur.optInt("relative_humidity_2m")}%, wind ${cur.optDouble("wind_speed_10m")} km/h, " +
            "code ${cur.optInt("weather_code")}."
    }

    private fun clock(tz: String): String {
        val zone = if (tz.isBlank()) TimeZone.getDefault() else TimeZone.getTimeZone(tz)
        val fmt = java.text.SimpleDateFormat("EEE, d MMM yyyy HH:mm", Locale.US)
        fmt.timeZone = zone
        return "${fmt.format(Date())} (${zone.getDisplayName(false, TimeZone.SHORT)})"
    }
}
