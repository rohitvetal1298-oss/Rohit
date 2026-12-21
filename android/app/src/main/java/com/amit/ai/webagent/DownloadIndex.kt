package com.amit.ai.webagent

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.util.Locale

data class DownloadRecord(val normUrl: String, val fileName: String, val sizeBytes: Long, val path: String, val savedAt: Long)

/** Where the index JSON lives. A file in the app's private storage on the phone, in memory in tests. */
interface IndexStore {
    fun load(): String?
    fun save(json: String)
}

class FileIndexStore(private val file: File) : IndexStore {
    override fun load(): String? = try { if (file.isFile) file.readText() else null } catch (_: Exception) { null }
    override fun save(json: String) { try { file.writeText(json) } catch (_: Exception) {} }
}

/**
 * Duplicate-download check: remembers verified downloads (normalized URL, file name, size, path) in one small
 * JSON file. An entry whose file has since been deleted is ignored and dropped.
 */
class DownloadIndex(
    private val store: IndexStore,
    private val probe: FileProbe = JavaFileProbe,
    private val maxEntries: Int = 200,
) {
    @Synchronized fun findByUrl(url: String): DownloadRecord? {
        val n = normalizeUrl(url)
        return live().firstOrNull { it.normUrl == n }
    }

    @Synchronized fun findByNameAndSize(fileName: String, sizeBytes: Long): DownloadRecord? =
        if (fileName.isBlank() || sizeBytes <= 0) null
        else live().firstOrNull { it.sizeBytes == sizeBytes && it.fileName.equals(fileName, ignoreCase = true) }

    @Synchronized fun record(url: String, fileName: String, sizeBytes: Long, path: String, now: Long = System.currentTimeMillis()) {
        val n = normalizeUrl(url)
        val all = live().filterNot { it.normUrl == n || it.path == path } + DownloadRecord(n, fileName, sizeBytes, path, now)
        write(all.takeLast(maxEntries))
    }

    private fun live(): List<DownloadRecord> {
        val all = read()
        val alive = all.filter { probe.exists(it.path) }
        if (alive.size != all.size) write(alive)
        return alive
    }

    private fun read(): List<DownloadRecord> = try {
        val a = JSONArray(store.load() ?: "[]")
        (0 until a.length()).mapNotNull { i ->
            a.optJSONObject(i)?.let {
                DownloadRecord(it.optString("u"), it.optString("n"), it.optLong("s"), it.optString("p"), it.optLong("t"))
            }
        }.filter { it.normUrl.isNotEmpty() && it.path.isNotEmpty() }
    } catch (_: Exception) { emptyList() }

    private fun write(list: List<DownloadRecord>) {
        val a = JSONArray()
        list.forEach { a.put(JSONObject().put("u", it.normUrl).put("n", it.fileName).put("s", it.sizeBytes).put("p", it.path).put("t", it.savedAt)) }
        store.save(a.toString())
    }

    companion object {
        /** Lower-case scheme/host, no fragment, no default port, sorted query, no trailing slash. */
        fun normalizeUrl(url: String): String = try {
            val u = URI(url.trim())
            val scheme = u.scheme?.lowercase(Locale.ROOT) ?: return url.trim()
            val host = u.host?.lowercase(Locale.ROOT) ?: return url.trim()
            val port = if (u.port == -1 || (scheme == "http" && u.port == 80) || (scheme == "https" && u.port == 443)) "" else ":${u.port}"
            val path = (u.rawPath ?: "").let { if (it.length > 1) it.trimEnd('/') else "" }
            val query = u.rawQuery?.split('&')?.filter { it.isNotEmpty() }?.sorted()?.joinToString("&")
            "$scheme://$host$port$path" + (if (query.isNullOrEmpty()) "" else "?$query")
        } catch (_: Exception) { url.trim() }
    }
}
