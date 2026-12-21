package com.amit.ai

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Private, on-device log of recent notifications (kept in this app's own
 * storage only: never in Settings, a backup or a chat). Newest last.
 *
 * Bounded on purpose: at most [MAX_ITEMS] entries and nothing older than
 * [MAX_AGE_MS], so an OTP or a message does not sit on the phone for weeks.
 */
object NotificationStore {
    private const val FILE = "amit_notifs"
    private const val KEY_ITEMS = "items"
    private const val KEY_CAPTURE = "capture"
    const val MAX_ITEMS = 300
    const val MAX_AGE_MS = 48L * 60 * 60 * 1000
    private val lock = Any()

    private fun prefs(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** JS switches this from Settings; on by default so boot-time capture works. */
    fun capture(c: Context): Boolean = prefs(c).getBoolean(KEY_CAPTURE, true)

    fun setCapture(c: Context, on: Boolean) {
        prefs(c).edit().putBoolean(KEY_CAPTURE, on).apply()
    }

    private fun read(c: Context): JSONArray =
        try {
            JSONArray(prefs(c).getString(KEY_ITEMS, "[]") ?: "[]")
        } catch (_: Throwable) {
            JSONArray()
        }

    private fun write(c: Context, arr: JSONArray) {
        prefs(c).edit().putString(KEY_ITEMS, arr.toString()).apply()
    }

    fun add(c: Context, pkg: String, app: String, title: String, text: String, time: Long) {
        synchronized(lock) {
            val old = read(c)
            val cutoff = System.currentTimeMillis() - MAX_AGE_MS
            val kept = ArrayList<JSONObject>()
            for (i in 0 until old.length()) {
                val o = old.optJSONObject(i) ?: continue
                if (o.optLong("time") >= cutoff) kept.add(o)
            }
            // An app often re-posts the same notification (updates, retries):
            // skip an identical one seen in the last few minutes.
            val dupSince = time - 10 * 60 * 1000
            for (i in kept.indices.reversed()) {
                val o = kept[i]
                if (o.optLong("time") < dupSince) break
                if (o.optString("pkg") == pkg && o.optString("title") == title && o.optString("text") == text) return
            }
            kept.add(
                JSONObject()
                    .put("pkg", pkg)
                    .put("app", app)
                    .put("title", title)
                    .put("text", text)
                    .put("time", time)
            )
            val from = if (kept.size > MAX_ITEMS) kept.size - MAX_ITEMS else 0
            val out = JSONArray()
            for (i in from until kept.size) out.put(kept[i])
            write(c, out)
        }
    }

    /** Newest first. [app] matches the app name or package, case-insensitive. */
    fun recent(c: Context, limit: Int, sinceMs: Long, app: String): JSONArray {
        synchronized(lock) {
            val all = read(c)
            val q = app.trim().lowercase()
            val out = JSONArray()
            var i = all.length() - 1
            while (i >= 0 && out.length() < limit) {
                val o = all.optJSONObject(i)
                i--
                if (o == null) continue
                if (o.optLong("time") < sinceMs) continue
                if (q.isNotEmpty() &&
                    !o.optString("app").lowercase().contains(q) &&
                    !o.optString("pkg").lowercase().contains(q)
                ) continue
                out.put(o)
            }
            return out
        }
    }

    fun clear(c: Context) {
        synchronized(lock) { write(c, JSONArray()) }
    }
}
