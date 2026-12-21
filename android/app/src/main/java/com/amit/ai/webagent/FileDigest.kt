package com.amit.ai.webagent

import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.security.MessageDigest

/**
 * Sovereign · Module 5 — streaming SHA-256. The file is read in 64 KB chunks, so a 200 MB PDF never sits in RAM
 * (4 GB phones). Pure JVM (no Android classes), unit-tested with the published SHA-256 vectors.
 */
object FileDigest {
    private const val CHUNK = 64 * 1024

    fun sha256Hex(file: File): String {
        val md = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { ins ->
            val buf = ByteArray(CHUNK)
            while (true) {
                val n = ins.read(buf)
                if (n < 0) break
                md.update(buf, 0, n)
            }
        }
        return hex(md.digest())
    }

    fun sha256Hex(bytes: ByteArray): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

    private fun hex(b: ByteArray): String {
        val sb = StringBuilder(b.size * 2)
        for (x in b) sb.append(String.format("%02x", x.toInt() and 0xFF))
        return sb.toString()
    }
}

/**
 * One call that tells JS everything the SHA-256 / duplicate gate needs about a file on disk:
 * exists, size, SHA-256, and whether it is a REAL file of the kind its name promises
 * (HTML error page as .pdf / .apk, wrong signature, APK without AndroidManifest.xml -> ok=false).
 * The signature rules are the existing [WebMissionVerifier]; nothing new is invented here.
 */
object FileInspector {
    fun inspect(path: String, withHash: Boolean, verifier: WebMissionVerifier = WebMissionVerifier()): JSONObject {
        val f = File(path)
        if (!f.isFile) return JSONObject().put("exists", false).put("ok", false).put("reason", "the saved file is missing")
            .put("sha256", "").put("sizeBytes", 0).put("name", WebMissionVerifier.displayName(path))
        val v = verifier.verifyDownload(DownloadOutcome(url = "", path = path, completed = true))
        val sha = if (withHash) try { FileDigest.sha256Hex(f) } catch (e: Exception) { "" } else ""
        val o = JSONObject().put("exists", true).put("ok", v.ok).put("reason", v.reason)
            .put("sha256", sha).put("sizeBytes", f.length()).put("name", v.fileName.ifBlank { WebMissionVerifier.displayName(path) })
            .put("isApk", v.isApk)
        try { Log.i("JarvisSovereign", "Integrity | native ${o.optString("name")} ok=${v.ok} size=${f.length()} sha256=${sha.take(12)}") } catch (_: Throwable) { /* plain JVM tests have no android.util.Log */ }
        return o
    }
}
