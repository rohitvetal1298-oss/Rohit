package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** In-memory "disk" so the verifier and the duplicate index are tested without Android or real files. */
class FakeProbe : FileProbe {
    class F(val bytes: ByteArray, val size: Long = bytes.size.toLong(), val zipEntries: Set<String> = emptySet())
    val files = HashMap<String, F>()
    val deleted = ArrayList<String>()
    fun put(path: String, head: ByteArray, size: Long = head.size.toLong(), zip: Set<String> = emptySet()) { files[path] = F(head, size, zip) }
    override fun exists(path: String) = files.containsKey(path)
    override fun length(path: String) = files[path]?.size ?: 0
    override fun head(path: String, n: Int) = files[path]?.bytes?.take(n)?.toByteArray() ?: ByteArray(0)
    override fun hasZipEntry(path: String, entry: String) = files[path]?.zipEntries?.contains(entry) == true
    override fun delete(path: String): Boolean { deleted += path; return files.remove(path) != null }
}

class MemStore : IndexStore {
    var json: String? = null
    override fun load() = json
    override fun save(json: String) { this.json = json }
}

private val PDF = "%PDF-1.7\n1 0 obj".toByteArray()
private val HTML = "<!DOCTYPE html><html><head><title>Ad</title></head>".toByteArray()
private val ZIP = byteArrayOf(0x50, 0x4B, 0x03, 0x04, 0, 0, 0, 0)

class WebMissionVerifierTest {
    private val probe = FakeProbe()
    private val v = WebMissionVerifier(probe)
    private fun dl(path: String, mime: String? = null, completed: Boolean = true) =
        DownloadOutcome("https://x.test/f", path, completed, mime = mime)

    @Test fun realPdfPasses() {
        probe.put("/d/1700000000000_notes.pdf", PDF, size = 250_000)
        val r = v.verifyDownload(dl("/d/1700000000000_notes.pdf", "application/pdf"))
        assertTrue(r.reason, r.ok)
        assertEquals("notes.pdf", r.fileName)
        assertFalse(r.isApk)
    }

    @Test fun htmlPageDisguisedAsPdfIsRejectedAndMarkedForDeletion() {
        probe.put("/d/a.pdf", HTML, size = 40_000)
        val r = v.verifyDownload(dl("/d/a.pdf", "application/pdf"))
        assertFalse(r.ok); assertTrue(r.reason, r.reason.contains("HTML")); assertTrue(r.discard)
    }

    @Test fun serverSendingTextHtmlIsRejected() {
        probe.put("/d/a.pdf", PDF, size = 40_000)
        val r = v.verifyDownload(dl("/d/a.pdf", "text/html; charset=utf-8"))
        assertFalse(r.ok); assertTrue(r.reason, r.reason.contains("text/html"))
    }

    @Test fun emptyAndTinyFilesAreRejected() {
        probe.put("/d/z.pdf", ByteArray(0), size = 0)
        assertTrue(v.verifyDownload(dl("/d/z.pdf")).reason.contains("empty"))
        probe.put("/d/t.pdf", PDF, size = 300)
        assertFalse(v.verifyDownload(dl("/d/t.pdf")).ok)
    }

    @Test fun wrongSignatureIsRejected() {
        probe.put("/d/b.pdf", "just some text, not a pdf at all".toByteArray(), size = 50_000)
        assertTrue(v.verifyDownload(dl("/d/b.pdf")).reason.contains("signature"))
    }

    @Test fun apkNeedsManifestAndIsFlagged() {
        probe.put("/d/1700000000000_app.apk", ZIP, size = 5_000_000, zip = setOf("AndroidManifest.xml", "classes.dex"))
        val ok = v.verifyDownload(dl("/d/1700000000000_app.apk", "application/vnd.android.package-archive"))
        assertTrue(ok.reason, ok.ok); assertTrue(ok.isApk); assertEquals("app.apk", ok.fileName); assertEquals(5_000_000L, ok.sizeBytes)
        probe.put("/d/fake.apk", ZIP, size = 5_000_000, zip = setOf("readme.txt"))
        assertTrue(v.verifyDownload(dl("/d/fake.apk")).reason.contains("AndroidManifest"))
        probe.put("/d/small.apk", ZIP, size = 2_000, zip = setOf("AndroidManifest.xml"))
        assertFalse(v.verifyDownload(dl("/d/small.apk")).ok)
    }

    @Test fun unfinishedOrMissingDownloadsAreNotOkButNotDeleted() {
        probe.put("/d/big.pdf", PDF, size = 10_000)
        val r = v.verifyDownload(dl("/d/big.pdf", completed = false))
        assertFalse(r.ok); assertFalse(r.discard)
        assertFalse(v.verifyDownload(dl("/d/gone.pdf")).ok)
        assertFalse(v.verifyDownload(DownloadOutcome("u", null, false, "x")).ok)
    }

    @Test fun textResultsMustBeNonEmptyAndNotHtml() {
        assertNull(v.verifyText("ABCD-1234-EFGH"))
        assertNull(v.verifyText("Last date: 5 Jan 2027. Fee: Rs 100 (a < b)."))
        assertNotNull(v.verifyText(null)); assertNotNull(v.verifyText("   "))
        assertNotNull(v.verifyText("<!DOCTYPE html><html><body>x</body></html>"))
        assertNotNull(v.verifyText("<div class=\"k\"><span>KEY</span></div>"))
    }
}

class DownloadIndexTest {
    private val probe = FakeProbe()
    private val store = MemStore()
    private val index = DownloadIndex(store, probe)

    @Test fun urlsAreNormalized() {
        val a = DownloadIndex.normalizeUrl("HTTPS://Example.com:443/files/a.pdf/?b=2&a=1#frag")
        assertEquals("https://example.com/files/a.pdf?a=1&b=2", a)
        assertEquals(a, DownloadIndex.normalizeUrl("https://example.com/files/a.pdf?a=1&b=2"))
    }

    @Test fun sameUrlOrSameNameAndSizeIsADuplicateOnlyWhileTheFileExists() {
        probe.put("/d/1_a.pdf", PDF, size = 1234)
        index.record("https://x.test/a.pdf?id=1", "a.pdf", 1234, "/d/1_a.pdf")
        assertEquals("/d/1_a.pdf", index.findByUrl("https://X.test/a.pdf?id=1#top")?.path)
        assertEquals("/d/1_a.pdf", index.findByNameAndSize("A.PDF", 1234)?.path)
        assertNull(index.findByNameAndSize("a.pdf", 999))
        assertNull(index.findByUrl("https://x.test/other.pdf"))
        // survives a "restart" (new index over the same store)
        assertNotNull(DownloadIndex(store, probe).findByUrl("https://x.test/a.pdf?id=1"))
        probe.files.clear()                                   // user deleted the file
        assertNull(index.findByUrl("https://x.test/a.pdf?id=1"))
    }

    @Test fun verifierRemembersOnlyVerifiedFreshDownloads() {
        probe.put("/d/1700000000000_n.pdf", PDF, size = 9_000)
        val ver = WebMissionVerifier(probe, index)
        val out = DownloadOutcome("https://x.test/n.pdf", "/d/1700000000000_n.pdf", true, fileName = "n.pdf")
        ver.remember(out, ver.verifyDownload(out))
        assertNotNull(index.findByUrl("https://x.test/n.pdf"))
        assertNotNull(index.findByNameAndSize("n.pdf", 9_000))
    }
}
