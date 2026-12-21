package com.amit.ai

import android.content.ComponentName
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import android.os.Bundle
import android.util.Log
import rikka.shizuku.Shizuku
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Small lifecycle-aware Shizuku state controller.
 *
 * Owns Shizuku binder/permission state and the lazily bound shell UserService.
 * Shell commands are executed only after the binder and runtime permission are verified.
 */
internal object ShizukuController {
    private const val TAG = "AmitShizuku"
    const val REQUEST_CODE = 7301

    @Volatile
    private var binderAlive: Boolean = false

    @Volatile
    private var permissionGranted: Boolean = false

    @Volatile
    private var initialized: Boolean = false

    @Volatile
    private var permissionCallback: ((Boolean) -> Unit)? = null

    @Volatile
    private var shellService: IShizukuShellService? = null

    private var shellBinding = false
    private var shellBindLatch: CountDownLatch? = null

    private val shellArgs: Shizuku.UserServiceArgs by lazy {
        Shizuku.UserServiceArgs(ComponentName(BuildConfig.APPLICATION_ID, ShizukuShellUserService::class.java.name))
            .processNameSuffix("shizuku-shell")
            .tag("amitai-shizuku-shell")
            .version(1)
            .debuggable(BuildConfig.DEBUG)
            .daemon(false)
    }

    private val shellConnection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
            shellService = IShizukuShellService.Stub.asInterface(service)
            synchronized(this@ShizukuController) {
                shellBinding = false
                shellBindLatch?.countDown()
                shellBindLatch = null
            }
        }

        override fun onServiceDisconnected(name: ComponentName?) {
            shellService = null
            synchronized(this@ShizukuController) {
                shellBinding = false
                shellBindLatch?.countDown()
                shellBindLatch = null
            }
        }
    }

    private val binderReceivedListener = Shizuku.OnBinderReceivedListener {
        refreshState()
    }

    private val binderDeadListener = Shizuku.OnBinderDeadListener {
        binderAlive = false
        permissionGranted = false
        shellService = null
        shellBinding = false
        shellBindLatch?.countDown()
        shellBindLatch = null
        Log.i(TAG, "Shizuku binder disconnected")
    }

    private val permissionResultListener = Shizuku.OnRequestPermissionResultListener { requestCode, grantResult ->
        if (requestCode == REQUEST_CODE) {
            val granted = grantResult == PackageManager.PERMISSION_GRANTED
            permissionGranted = granted
            permissionCallback?.also { callback ->
                permissionCallback = null
                callback(granted)
            }
        }
    }

    @Synchronized
    fun initialize() {
        if (initialized) {
            refreshState()
            return
        }
        try {
            Shizuku.addBinderReceivedListenerSticky(binderReceivedListener)
            Shizuku.addBinderDeadListener(binderDeadListener)
            Shizuku.addRequestPermissionResultListener(permissionResultListener)
            initialized = true
            refreshState()
        } catch (t: Throwable) {
            binderAlive = false
            permissionGranted = false
            Log.w(TAG, "Unable to initialize Shizuku listeners", t)
        }
    }

    @Synchronized
    fun destroy() {
        if (!initialized) return
        try {
            try {
                Shizuku.unbindUserService(shellArgs, shellConnection, true)
            } catch (_: Throwable) {
                // The service may already have died with the Shizuku binder.
            }
            shellService = null
            shellBinding = false
            shellBindLatch?.countDown()
            shellBindLatch = null
            Shizuku.removeBinderReceivedListener(binderReceivedListener)
            Shizuku.removeBinderDeadListener(binderDeadListener)
            Shizuku.removeRequestPermissionResultListener(permissionResultListener)
        } catch (t: Throwable) {
            Log.w(TAG, "Unable to unregister Shizuku listeners", t)
        } finally {
            initialized = false
            permissionCallback = null
        }
    }

    fun refreshState() {
        val alive = try {
            Shizuku.pingBinder()
        } catch (_: Throwable) {
            false
        }
        binderAlive = alive
        permissionGranted = if (alive) {
            try {
                Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED
            } catch (_: Throwable) {
                false
            }
        } else {
            false
        }
    }

    /** Execute a validated argv command through the Shizuku shell UserService. Call from Dispatchers.IO. */
    fun execute(argv: Array<String>, timeoutMs: Long): Bundle {
        if (!hasPermission()) throw IllegalStateException("Shizuku is not running or permission is not granted")
        val remote = ensureShellService()
        if (!hasPermission()) throw IllegalStateException("Shizuku permission was lost before command execution")
        return remote.execute(argv, timeoutMs)
    }

    private fun ensureShellService(): IShizukuShellService {
        shellService?.let { if (it.asBinder().isBinderAlive) return it }
        val latch: CountDownLatch
        synchronized(this) {
            shellService?.let { if (it.asBinder().isBinderAlive) return it }
            if (shellBinding) {
                latch = shellBindLatch ?: throw IllegalStateException("Shizuku shell binding state is invalid")
            } else {
                shellBinding = true
                latch = CountDownLatch(1)
                shellBindLatch = latch
                try {
                    Shizuku.bindUserService(shellArgs, shellConnection)
                } catch (t: Throwable) {
                    shellBinding = false
                    shellBindLatch = null
                    throw t
                }
            }
        }
        if (!latch.await(8, TimeUnit.SECONDS)) {
            synchronized(this) {
                shellBinding = false
                shellBindLatch = null
            }
            throw IllegalStateException("Timed out while starting the Shizuku shell service")
        }
        return shellService?.takeIf { it.asBinder().isBinderAlive }
            ?: throw IllegalStateException("Shizuku shell service disconnected")
    }

    fun isBinderAlive(): Boolean = binderAlive

    fun hasPermission(): Boolean {
        refreshState()
        return binderAlive && permissionGranted
    }

    fun requestPermission(callback: (Boolean) -> Unit): Boolean {
        refreshState()
        if (!binderAlive) return false
        if (permissionGranted) {
            callback(true)
            return true
        }
        synchronized(this) {
            if (permissionCallback != null) return false
            permissionCallback = callback
        }
        return try {
            Shizuku.requestPermission(REQUEST_CODE)
            true
        } catch (t: Throwable) {
            synchronized(this) { permissionCallback = null }
            Log.w(TAG, "Shizuku permission request failed", t)
            false
        }
    }
}
