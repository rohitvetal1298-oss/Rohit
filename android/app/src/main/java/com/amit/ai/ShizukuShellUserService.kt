package com.amit.ai

import android.os.Bundle
import android.util.Log
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Shizuku UserService. This process runs with Shizuku's shell identity (UID 2000),
 * not as root. Commands are passed as argv; no shell interpolation is performed.
 */
class ShizukuShellUserService : IShizukuShellService.Stub() {
    override fun execute(argv: Array<out String>?, timeoutMs: Long): Bundle {
        val result = Bundle()
        val safeArgv = argv?.toList().orEmpty()
        val validationError = validate(safeArgv)
        if (validationError != null) {
            return result.apply {
                putString("output", "")
                putString("error", validationError)
                putInt("exitCode", -1)
                putBoolean("success", false)
                putBoolean("timedOut", false)
            }
        }

        val boundedTimeout = timeoutMs.coerceIn(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)
        val readers = Executors.newFixedThreadPool(2) { runnable ->
            Thread(runnable, "AmitShizukuStreamReader").apply { isDaemon = true }
        }
        var process: Process? = null
        try {
            process = ProcessBuilder(safeArgv).redirectErrorStream(false).start()
            val stdoutFuture = readers.submit(Callable { readCapped(process.inputStream) })
            val stderrFuture = readers.submit(Callable { readCapped(process.errorStream) })
            val finished = process.waitFor(boundedTimeout, TimeUnit.MILLISECONDS)
            if (!finished) {
                process.destroy()
                if (!process.waitFor(250, TimeUnit.MILLISECONDS)) process.destroyForcibly()
            }
            val exit = if (finished) process.exitValue() else -1
            val stdout = runCatching { stdoutFuture.get(2, TimeUnit.SECONDS) }.getOrDefault("")
            val stderr = runCatching { stderrFuture.get(2, TimeUnit.SECONDS) }.getOrDefault("")
            return result.apply {
                putString("output", stdout)
                putString("error", if (finished) stderr else listOf(stderr, "Command timed out after ${boundedTimeout}ms").filter { it.isNotBlank() }.joinToString("\n"))
                putInt("exitCode", exit)
                putBoolean("success", finished && exit == 0)
                putBoolean("timedOut", !finished)
            }
        } catch (t: Throwable) {
            Log.w(TAG, "Shizuku command failed", t)
            return result.apply {
                putString("output", "")
                putString("error", t.message ?: t.javaClass.simpleName)
                putInt("exitCode", -1)
                putBoolean("success", false)
                putBoolean("timedOut", false)
            }
        } finally {
            runCatching { process?.inputStream?.close() }
            runCatching { process?.errorStream?.close() }
            runCatching { process?.outputStream?.close() }
            readers.shutdownNow()
        }
    }

    private fun validate(argv: List<String>): String? {
        if (argv.isEmpty()) return "Command arguments are empty"
        if (argv.size > MAX_ARGUMENTS) return "Too many command arguments"
        if (argv.any { it.isEmpty() || it.length > MAX_ARGUMENT_LENGTH || it.contains('\u0000') }) {
            return "Command contains an empty, oversized, or invalid argument"
        }
        val executable = argv.first().substringAfterLast('/')
        if (executable !in ALLOWED_EXECUTABLES) return "Command is not in the Shizuku automation allowlist: $executable"
        // Never accept a shell interpreter: all calls must remain argv-based.
        if (executable in SHELL_EXECUTABLES) return "Shell interpreters are not allowed"
        return null
    }

    /** Drain the entire pipe to avoid blocking the child, while retaining a bounded prefix. */
    private fun readCapped(stream: InputStream): String {
        val retained = ByteArrayOutputStream()
        val buffer = ByteArray(4096)
        var remaining = MAX_CAPTURE_BYTES
        stream.use {
            while (true) {
                val count = it.read(buffer)
                if (count < 0) break
                if (remaining > 0) {
                    val keep = minOf(count, remaining)
                    retained.write(buffer, 0, keep)
                    remaining -= keep
                }
            }
        }
        val text = retained.toString(Charsets.UTF_8.name())
        return if (remaining == 0) "$text\n[output truncated at $MAX_CAPTURE_BYTES bytes]" else text
    }

    override fun destroy() {
        Log.i(TAG, "Shizuku shell UserService destroyed")
        System.exit(0)
    }

    companion object {
        private const val TAG = "AmitShizukuShell"
        private const val MIN_TIMEOUT_MS = 250L
        private const val MAX_TIMEOUT_MS = 30_000L
        private const val MAX_ARGUMENTS = 48
        private const val MAX_ARGUMENT_LENGTH = 4096
        private const val MAX_CAPTURE_BYTES = 64 * 1024
        // The JS layer (shizukuPolicy.ts) decides which of these need the owner's PIN or are refused.
        // Never add: sh, su, find, xargs, env, nohup, busybox, toybox (they can start any program).
        private val ALLOWED_EXECUTABLES = setOf(
            "input", "am", "monkey", "settings", "pm", "wm", "cmd", "getprop", "dumpsys",
            "svc", "appops", "content", "logcat", "top", "ps", "df", "du", "uptime", "ls", "cat", "id", "ip",
            "screencap", "rm", "mv", "cp", "reboot",
        )
        private val SHELL_EXECUTABLES = setOf("sh", "bash", "ash", "zsh")
    }
}
