package com.amit.ai

import android.content.Context
import android.content.Intent
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Bundle
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.telecom.TelecomManager
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import android.os.Build
import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class AmitResearchModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {
    override fun getName() = "AmitResearch"

    @ReactMethod
    fun torch(on: Boolean, promise: Promise) {
        try {
            val cm = ctx.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val id = cm.cameraIdList.firstOrNull {
                cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            } ?: return promise.reject("torch", "This phone has no flash")
            cm.setTorchMode(id, on)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("torch", e.message, e)
        }
    }

    @ReactMethod
    fun battery(promise: Promise) {
        try {
            val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as BatteryManager
            val map = Arguments.createMap()
            map.putInt("percent", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY))
            map.putBoolean("charging", bm.isCharging)
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("battery", e.message, e)
        }
    }

    /** Sovereign lane scheduler: free RAM and Android's own low-memory flag (cheap, no permission needed). */
    @ReactMethod
    fun memoryInfo(promise: Promise) {
        try {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            val mi = android.app.ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            val map = Arguments.createMap()
            map.putInt("availMb", (mi.availMem / (1024 * 1024)).toInt())
            map.putBoolean("lowMemory", mi.lowMemory)
            promise.resolve(map)
        } catch (e: Exception) {
            promise.reject("memory", e.message, e)
        }
    }

    /** Contacts whose name contains the text, as "name|number". Needs READ_CONTACTS. */
    @ReactMethod
    fun findContacts(name: String, promise: Promise) {
        try {
            val found = linkedMapOf<String, String>()
            ctx.contentResolver.query(
                Phone.CONTENT_URI, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER),
                "${Phone.DISPLAY_NAME} LIKE ?", arrayOf("%$name%"), null,
            )?.use { c ->
                while (c.moveToNext() && found.size < 8) {
                    val number = c.getString(1) ?: continue
                    found.putIfAbsent(number.filter { it.isDigit() }.takeLast(10), "${c.getString(0)}|$number")
                }
            }
            val out = Arguments.createArray()
            found.values.forEach { out.pushString(it) }
            promise.resolve(out)
        } catch (e: Exception) {
            promise.reject("contacts", e.message, e)
        }
    }

    /** Places the call directly. Needs CALL_PHONE. */
    @ReactMethod
    fun placeCall(number: String, promise: Promise) {
        try {
            val tm = ctx.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            tm.placeCall(Uri.fromParts("tel", number, null), Bundle())
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("call", e.message, e)
        }
    }

    @ReactMethod
    fun start() {
        try {
            val i = Intent(ctx, ResearchService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        } catch (e: Throwable) {
            Log.w("AmitResearch", "could not start", e)
        }
    }

    /** Same service, but for a long job (study upload overnight): own notification title and time limit. */
    @ReactMethod
    fun startLong(title: String, hours: Int) {
        try {
            val i = Intent(ctx, ResearchService::class.java)
                .putExtra(ResearchService.EXTRA_TITLE, title)
                .putExtra(ResearchService.EXTRA_TIMEOUT_MS, hours.coerceIn(1, 24) * 60L * 60 * 1000)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        } catch (e: Throwable) {
            Log.w("AmitResearch", "could not start long job", e)
        }
    }
}
