package com.amit.ai.webagent

import java.io.File
import java.io.RandomAccessFile
import java.util.Locale
import java.util.zip.ZipFile

/** The little file access the verifier needs, so JVM tests can use a fake instead of the real disk. */
interface FileProbe {
    fun exists(path: String): Boolean
    fun length(path: String): Long
    fun head(path: String, n: Int): ByteArray
    fun hasZipEntry(path: String, entry: String): Boolean
    fun delete(path: String): Boolean
}

object JavaFileProbe : FileProbe {
    override fun exists(path: String) = File(path).isFile
    override fun length(path: String) = File(path).length()
    override fun head(path: String, n: Int): ByteArray = try {
        RandomAccessFile(path, "r").use { f ->
            val buf = ByteArray(minOf(n.toLong(), f.length()).toInt())
            f.readFully(buf); buf
        }
    } catch (_: Exception) { ByteArray(0) }
    override fun hasZipEntry(path: String, entry: String) = try {
        ZipFile(path).use { it.getEntry(entry) != null }
    } catch (_: Exception) { false }
    override fun delete(path: String) = try { File(path).delete() } catch (_: Exception) { false }
}

/** [discard] = the file is junk and should be deleted (false for a download that is merely unfinished). */
data class Verdict(
    val ok: Boolean,
    val reason: String,
    val fileName: String = "",
    val sizeBytes: Long = 0,
    val isApk: Boolean = false,
    val discard: Boolean = false,
)

/**
 * Result verifier: nothing is reported as DONE before it passes here.
 *  - FILE / PDF / APK downloads: file exists, realistic size, MIME + extension + file signature agree, and it is
 *    not an HTML page (fake ad redirect / error page) wearing a .pdf / .apk name.
 *  - KEY / DATA text: non-empty and not raw HTML.
 * Pure Kotlin apart from [FileProbe], so it is unit-tested on the JVM.
 */
class WebMissionVerifier(
    private val probe: FileProbe = JavaFileProbe,
    private val index: DownloadIndex? = null,
) {
    fun verifyDownload(dl: DownloadOutcome): Verdict {
        val path = dl.path ?: return Verdict(false, "no file path was returned")
        if (!dl.completed) return Verdict(false, "download did not finish (${dl.error ?: "still in progress"})")
        if (!probe.exists(path)) return Verdict(false, "saved file is missing: $path")

        val size = probe.length(path)
        val name = dl.fileName?.takeIf { it.isNotBlank() } ?: displayName(path)
        val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
        fun bad(why: String) = Verdict(false, why, name, size, discard = true)

        if (size <= 0L) return bad("file is empty (0 bytes)")
        val min = MIN_SIZE[ext] ?: DEFAULT_MIN_SIZE
        if (size < min) return bad("file is only $size bytes; a real .$ext is at least $min bytes")

        val mime = dl.mime?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (ext !in TEXT_EXT && (mime.startsWith("text/") || mime == "application/json" || mime == "application/xhtml+xml"))
            return bad("server sent '$mime', not a .$ext file")

        val head = probe.head(path, 1024)
        if (ext !in TEXT_EXT && looksLikeHtml(head))
            return bad("file is really an HTML page (fake ad redirect or error page), not a .$ext")

        signatureProblem(ext, head)?.let { return bad(it) }
        if (ext == "apk" && !probe.hasZipEntry(path, "AndroidManifest.xml"))
            return bad("not a real APK (no AndroidManifest.xml inside)")

        return Verdict(true, "ok (${sizeText(size)}, .$ext)", name, size, isApk = ext == "apk")
    }

    /** Returns null when [value] is a usable KEY / DATA result, else the reason it is not. */
    fun verifyText(value: String?): String? {
        val v = value?.trim().orEmpty()
        if (v.isEmpty()) return "result is empty"
        val lower = v.lowercase(Locale.ROOT)
        if (lower.startsWith("<!doctype") || lower.startsWith("<html")) return "result is a raw HTML page, not data"
        if (HTML_TAG.findAll(v).count() >= 2) return "result contains raw HTML markup, not clean data"
        return null
    }

    /** Remembers a verified file so the same download is not repeated. Duplicates are already recorded. */
    fun remember(dl: DownloadOutcome, v: Verdict) {
        if (!dl.duplicate && dl.path != null) index?.record(dl.url, v.fileName, v.sizeBytes, dl.path)
    }

    fun discard(path: String?) { if (path != null) probe.delete(path) }

    companion object {
        private val MIN_SIZE = mapOf("apk" to 50_000L, "pdf" to 1_000L)
        private const val DEFAULT_MIN_SIZE = 100L
        private val TEXT_EXT = setOf("txt", "csv", "json", "xml", "html", "htm", "md")
        private val HTML_TAG = Regex("<\\s*/?\\s*[a-zA-Z][a-zA-Z0-9]*(\\s[^>]*)?>")

        /** Files are saved as `<millis>_<name>`; the prefix is not part of the real name. */
        fun displayName(path: String) = File(path).name.replace(Regex("^\\d{10,}_"), "")

        fun sizeText(bytes: Long): String =
            if (bytes <= 0L) "unknown (the server did not report a size)"
            else String.format(Locale.US, "%,d bytes (%.2f MB)", bytes, bytes / 1048576.0)

        fun looksLikeHtml(head: ByteArray): Boolean {
            val s = String(head, Charsets.ISO_8859_1).trimStart('\uFEFF', ' ', '\n', '\r', '\t').lowercase(Locale.ROOT)
            return s.startsWith("<!doctype html") || s.startsWith("<html") || s.startsWith("<head") ||
                s.startsWith("<body") || s.take(512).contains("<html")
        }

        private fun startsWith(h: ByteArray, vararg sig: Int) =
            h.size >= sig.size && sig.indices.all { (h[it].toInt() and 0xFF) == sig[it] }

        /** Checks the first bytes against what the extension promises; null = fine or unknown type. */
        private fun signatureProblem(ext: String, h: ByteArray): String? {
            val ok = when (ext) {
                "pdf" -> String(h, Charsets.ISO_8859_1).contains("%PDF-")
                "apk", "zip", "docx", "xlsx", "pptx" -> startsWith(h, 0x50, 0x4B, 0x03, 0x04)
                "rar" -> startsWith(h, 0x52, 0x61, 0x72, 0x21)
                "7z" -> startsWith(h, 0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C)
                "doc", "xls", "ppt" -> startsWith(h, 0xD0, 0xCF, 0x11, 0xE0)
                "png" -> startsWith(h, 0x89, 0x50, 0x4E, 0x47)
                "jpg", "jpeg" -> startsWith(h, 0xFF, 0xD8, 0xFF)
                "gif" -> startsWith(h, 0x47, 0x49, 0x46, 0x38)
                else -> true
            }
            return if (ok) null else "file contents do not match a real .$ext (wrong file signature)"
        }
    }
}
