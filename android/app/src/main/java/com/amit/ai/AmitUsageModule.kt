package com.amit.ai

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Process
import android.provider.Settings
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import org.json.JSONArray
import org.json.JSONObject

/**
 * Screen time: which apps were on screen, and for how long, in a time window.
 *
 * Reads Android's usage events (UsageStatsManager). That needs the special
 * "Usage access" switch in system settings, which the user turns on by hand:
 * no app can grant it to itself. Only the top apps and their time leave this
 * module; nothing about what was done inside an app is read.
 *
 *   JS: src/lib/usage.ts → NativeModules.AmitUsage
 */
class AmitUsageModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

    override fun getName() = "AmitUsage"

    private fun granted(): Boolean {
        val ops = ctx.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= 29) {
            ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        } else {
            @Suppress("DEPRECATION")
            ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    @ReactMethod
    fun hasAccess(promise: Promise) {
        try {
            promise.resolve(granted())
        } catch (e: Throwable) {
            promise.reject("usage_access", e)
        }
    }

    /** Opens the system "Usage access" list; the user picks the app and switches it on. */
    @ReactMethod
    fun openSettings(promise: Promise) {
        try {
            val i = Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            ctx.startActivity(i)
            promise.resolve(true)
        } catch (e: Throwable) {
            promise.reject("usage_settings", e)
        }
    }

    /**
     * Foreground time per app between startMs and endMs (epoch ms), biggest first.
     * Returns JSON: {"totalMs":123,"apps":[{"pkg":"...","label":"...","ms":123}]}.
     * Only apps a person can open (they have a launcher icon) are counted; this app,
     * the home screen and system services are left out.
     */
    @ReactMethod
    fun topApps(startMs: Double, endMs: Double, limit: Int, promise: Promise) {
        try {
            if (!granted()) {
                promise.reject("usage_denied", "Usage access is not allowed")
                return
            }
            val start = startMs.toLong()
            val end = endMs.toLong()
            if (end <= start) {
                promise.resolve("""{"totalMs":0,"apps":[]}""")
                return
            }
            val usm = ctx.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            val events = usm.queryEvents(start, end)
            val ev = UsageEvents.Event()
            val openSince = HashMap<String, Long>()
            val totals = HashMap<String, Long>()

            fun close(pkg: String, at: Long) {
                val s = openSince.remove(pkg) ?: return
                if (at > s) totals[pkg] = (totals[pkg] ?: 0L) + (at - s)
            }

            while (events.hasNextEvent()) {
                events.getNextEvent(ev)
                val pkg = ev.packageName ?: continue
                when (ev.eventType) {
                    // 1 = activity resumed (MOVE_TO_FOREGROUND), 2 = activity paused (MOVE_TO_BACKGROUND)
                    1 -> if (!openSince.containsKey(pkg)) openSince[pkg] = ev.timeStamp
                    2 -> close(pkg, ev.timeStamp)
                    // 16 = screen turned off: nothing is in the foreground any more
                    16 -> for (p in openSince.keys.toList()) close(p, ev.timeStamp)
                }
            }
            for (p in openSince.keys.toList()) close(p, end)

            val pm = ctx.packageManager
            val home = HashSet<String>()
            val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
            for (r in pm.queryIntentActivities(homeIntent, PackageManager.MATCH_DEFAULT_ONLY)) {
                home.add(r.activityInfo.packageName)
            }

            val rows = ArrayList<Pair<String, Long>>()
            var total = 0L
            for ((pkg, ms) in totals) {
                if (pkg == ctx.packageName || pkg in home || ms < 1000L) continue
                if (pm.getLaunchIntentForPackage(pkg) == null) continue
                rows.add(pkg to ms)
                total += ms
            }
            rows.sortByDescending { it.second }

            val arr = JSONArray()
            for ((pkg, ms) in rows.take(limit.coerceIn(1, 50))) {
                val label = try {
                    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                } catch (e: Throwable) {
                    pkg
                }
                arr.put(JSONObject().put("pkg", pkg).put("label", label).put("ms", ms))
            }
            promise.resolve(JSONObject().put("totalMs", total).put("apps", arr).toString())
        } catch (e: Throwable) {
            promise.reject("usage_query", e)
        }
    }
}
