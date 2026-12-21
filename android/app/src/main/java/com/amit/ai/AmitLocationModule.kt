package com.amit.ai

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import androidx.core.location.LocationManagerCompat
import androidx.core.os.CancellationSignal
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableMap
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The phone's current position, so "yahan se Lakhimpur kitni door hai" and
 * "yahan aaspas hotel" need no place name from the user.
 *
 * Uses Android's own LocationManager (GPS + network), so there is no Google Play
 * Services dependency. The user grants the normal "location while using the app"
 * permission; JS asks for it (PermissionsAndroid) before calling getCurrent.
 *
 *   JS: src/lib/location.ts → NativeModules.AmitLocation
 */
class AmitLocationModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

  override fun getName() = "AmitLocation"

  private val main = Handler(Looper.getMainLooper())
  private val mainExecutor = Executor { r -> main.post(r) }

  private fun granted(): Boolean =
      ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
          PackageManager.PERMISSION_GRANTED ||
          ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
              PackageManager.PERMISSION_GRANTED

  private fun lm(): LocationManager =
      ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager

  private fun toMap(l: Location): WritableMap =
      Arguments.createMap().apply {
        putDouble("lat", l.latitude)
        putDouble("lng", l.longitude)
        putDouble("accuracy", if (l.hasAccuracy()) l.accuracy.toDouble() else -1.0)
        putDouble("time", l.time.toDouble())
        putString("provider", l.provider ?: "")
      }

  @ReactMethod
  fun hasPermission(promise: Promise) {
    promise.resolve(granted())
  }

  @ReactMethod
  fun isLocationOn(promise: Promise) {
    try {
      promise.resolve(LocationManagerCompat.isLocationEnabled(lm()))
    } catch (e: Throwable) {
      promise.resolve(false)
    }
  }

  /** Newest cached fix across providers, or null. Instant, no battery cost. */
  @ReactMethod
  fun getLastKnown(promise: Promise) {
    try {
      if (!granted()) return promise.reject("no_permission", "Location permission not granted")
      promise.resolve(bestLastKnown()?.let { toMap(it) })
    } catch (e: SecurityException) {
      promise.reject("no_permission", e)
    } catch (e: Throwable) {
      promise.reject("location_error", e)
    }
  }

  @Suppress("MissingPermission")
  private fun bestLastKnown(): Location? {
    val mgr = lm()
    var best: Location? = null
    for (p in mgr.getProviders(true)) {
      val l = try {
        mgr.getLastKnownLocation(p)
      } catch (_: Throwable) {
        null
      } ?: continue
      if (best == null || l.time > best.time) best = l
    }
    return best
  }

  /**
   * A fresh fix. Asks the network and GPS providers at once and takes the first
   * answer (network is quick, GPS is exact). After [timeoutMs] it settles for the
   * newest cached fix, and only rejects when there is nothing at all.
   */
  @Suppress("MissingPermission")
  @ReactMethod
  fun getCurrent(timeoutMs: Double, promise: Promise) {
    if (!granted()) return promise.reject("no_permission", "Location permission not granted")
    val mgr = lm()
    if (!LocationManagerCompat.isLocationEnabled(mgr)) {
      val cached = try { bestLastKnown() } catch (_: Throwable) { null }
      return if (cached != null) promise.resolve(toMap(cached))
      else promise.reject("location_off", "Phone location (GPS) is switched off")
    }

    val done = AtomicBoolean(false)
    val signals = ArrayList<CancellationSignal>()
    val settle: (Location?) -> Unit = settle@{ fix ->
      if (!done.compareAndSet(false, true)) return@settle
      signals.forEach { runCatching { it.cancel() } }
      val out = fix ?: runCatching { bestLastKnown() }.getOrNull()
      if (out != null) promise.resolve(toMap(out))
      else promise.reject("location_unavailable", "Could not get a location fix")
    }

    val providers = mgr.getProviders(true).filter {
      it == LocationManager.GPS_PROVIDER || it == LocationManager.NETWORK_PROVIDER
    }
    if (providers.isEmpty()) return settle(null)

    var pending = providers.size
    for (p in providers) {
      val sig = CancellationSignal()
      signals.add(sig)
      try {
        LocationManagerCompat.getCurrentLocation(mgr, p, sig, mainExecutor) { loc ->
          if (loc != null) settle(loc)
          else if (--pending == 0) settle(null)
        }
      } catch (e: Throwable) {
        if (--pending == 0) settle(null)
      }
    }
    main.postDelayed({ settle(null) }, timeoutMs.toLong().coerceIn(2000, 30000))
  }
}
