package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runner behaviour with the Phase 1 verifier switched on: fake-download rejection, APK gate, duplicates, text checks. */
class WebAgentVerifierRunnerTest {
    private val pageUrl = "https://a.test/"
    private val page = DistilledPageState(pageUrl, "T", "text", emptyList(), listOf("https://cdn.test/x"), false, false)

    private class Hands(val page: DistilledPageState, val downloads: ArrayDeque<DownloadOutcome>, val full: String? = null) : WebHands {
        val calls = ArrayList<String>()
        override suspend fun loadUrl(url: String) = page
        override suspend fun clickElementById(id: Int) = page
        override suspend fun waitAndDistill(seconds: Int) = page
        override suspend fun distillCurrentPage() = page
        override suspend fun takeDownload(): DownloadOutcome? = null
        override suspend fun downloadUrl(url: String): DownloadOutcome { calls += "dl $url"; return downloads.removeFirst() }
        override suspend fun fullVisibleText() = full
        override fun destroy() {}
    }

    private class Script(val acts: List<AgentAction>) : WebBrain {
        val seen = ArrayList<List<String>>()
        override suspend fun decide(task: WebAgentTask, step: Int, history: List<String>, state: DistilledPageState): AgentAction {
            seen += history.toList(); return acts[minOf(step - 1, acts.size - 1)]
        }
    }

    private val probe = FakeProbe()
    private val dl = AgentAction(ActionType.DOWNLOAD_URL, url = "https://cdn.test/x", reason = "found")
    private fun fileTask(t: TargetType = TargetType.FILE) = WebAgentTask(pageUrl, "get the file", t)

    @Test fun fakePdfIsRejectedDeletedAndTheNextRealOneIsAccepted() = runBlocking {
        probe.put("/d/1700000000001_fake.pdf", "<html><body>Please wait... ad</body></html>".toByteArray(), size = 30_000)
        probe.put("/d/1700000000002_real.pdf", "%PDF-1.4 real".toByteArray(), size = 120_000)
        val hands = Hands(page, ArrayDeque(listOf(
            DownloadOutcome("https://cdn.test/x", "/d/1700000000001_fake.pdf", true, mime = "application/pdf"),
            DownloadOutcome("https://cdn.test/y", "/d/1700000000002_real.pdf", true, mime = "application/pdf"))))
        val brain = Script(listOf(dl, dl.copy(url = "https://cdn.test/y")))
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(fileTask(), hands, brain, log = { logs += it }, verifier = WebMissionVerifier(probe))
        assertTrue(r.toString(), r is WebAgentResult.Success)
        assertEquals("/d/1700000000002_real.pdf", (r as WebAgentResult.Success).dataOrPath)
        assertEquals(listOf("/d/1700000000001_fake.pdf"), probe.deleted)
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] Verify | file=/d/1700000000001_fake.pdf ok=false") })
        assertTrue(brain.seen.last().any { it.startsWith("DOWNLOAD_REJECTED(") })        // the Brain is told why
    }

    @Test fun onlyFakeFilesEndsAsFailureNeverSuccess() = runBlocking {
        probe.put("/d/f.pdf", "<!doctype html><html></html>".toByteArray(), size = 20_000)
        val hands = Hands(page, ArrayDeque(List(3) { DownloadOutcome("https://cdn.test/x", "/d/f.pdf", true) }))
        val r = WebAgentRunner.run(fileTask().copy(maxSteps = 1), hands, Script(listOf(dl)), verifier = WebMissionVerifier(probe))
        assertTrue(r.toString(), r is WebAgentResult.Failure)
        assertTrue((r as WebAgentResult.Failure).error.contains("HTML"))
    }

    @Test fun apkIsConfirmedBeforeAnyDownloadAndNothingIsSavedOrInstalled() = runBlocking {
        // The engine stops at the HEAD check: no file path, only name + exact size + URL for the user.
        val hands = Hands(page, ArrayDeque(listOf(
            DownloadOutcome("https://cdn.test/x", null, false, fileName = "tool.apk", mime = ApkGate.APK_MIME,
                needsApkConfirmation = true, sizeBytes = 7_340_032L))))
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(fileTask(), hands, Script(listOf(dl)), log = { logs += it }, verifier = WebMissionVerifier(probe))
        assertEquals(WebAgentResult.NeedsApkConfirmation("tool.apk", 7_340_032L, "https://cdn.test/x"), r)
        val j = r.toJson()
        assertEquals("needs_apk_confirmation", j.getString("status"))
        assertEquals("7,340,032 bytes (7.00 MB)", j.getString("sizeText"))
        assertEquals("https://cdn.test/x", j.getString("sourceUrl"))
        assertFalse(j.has("path"))                                    // nothing was downloaded
        assertTrue(probe.files.isEmpty() && probe.deleted.isEmpty())
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] APK gate | BEFORE download | tool.apk") })
    }

    @Test fun unknownApkSizeIsStillAskedAboutAndSaidPlainly() = runBlocking {
        val hands = Hands(page, ArrayDeque(listOf(
            DownloadOutcome("https://cdn.test/x", null, false, fileName = "tool.apk", needsApkConfirmation = true))))
        val r = WebAgentRunner.run(fileTask(), hands, Script(listOf(dl)), verifier = WebMissionVerifier(probe))
        assertTrue(r is WebAgentResult.NeedsApkConfirmation)
        assertTrue(r.toJson().getString("sizeText").startsWith("unknown"))
    }

    @Test fun anApprovedApkThatIsDownloadedAndVerifiedIsSimplyASuccess() = runBlocking {
        probe.put("/d/1700000000003_tool.apk", byteArrayOf(0x50, 0x4B, 0x03, 0x04), size = 7_340_032, zip = setOf("AndroidManifest.xml"))
        val hands = Hands(page, ArrayDeque(listOf(
            DownloadOutcome("https://cdn.test/x", "/d/1700000000003_tool.apk", true, mime = ApkGate.APK_MIME))))
        val r = WebAgentRunner.run(fileTask(), hands, Script(listOf(dl)), verifier = WebMissionVerifier(probe))
        assertEquals("/d/1700000000003_tool.apk", (r as WebAgentResult.Success).dataOrPath)
    }

    @Test fun aFakeApkAfterApprovalIsStillRejected() = runBlocking {
        probe.put("/d/f.apk", "<html>ad</html>".toByteArray(), size = 90_000)
        val hands = Hands(page, ArrayDeque(List(2) { DownloadOutcome("https://cdn.test/x", "/d/f.apk", true) }))
        val r = WebAgentRunner.run(fileTask().copy(maxSteps = 1), hands, Script(listOf(dl)), verifier = WebMissionVerifier(probe))
        assertTrue(r.toString(), r is WebAgentResult.Failure)
        assertEquals(listOf("/d/f.apk"), probe.deleted)
    }

    @Test fun apkGateRecognisesNameMimeAndUrl() {
        assertTrue(ApkGate.isApk("Tool.APK", null))
        assertTrue(ApkGate.isApk("download.bin", "application/vnd.android.package-archive; charset=x"))
        assertTrue(ApkGate.isApk(null, null, "https://a.test/files/app.apk?token=1#x"))
        assertFalse(ApkGate.isApk("notes.pdf", "application/pdf", "https://a.test/notes.pdf"))
    }

    @Test fun duplicateDownloadIsReportedAsAlreadyDownloaded() = runBlocking {
        probe.put("/d/1700000000004_old.pdf", "%PDF-1.4".toByteArray(), size = 50_000)
        val hands = Hands(page, ArrayDeque(listOf(
            DownloadOutcome("https://cdn.test/x", "/d/1700000000004_old.pdf", true, duplicate = true, fileName = "old.pdf"))))
        val logs = ArrayList<String>()
        val r = WebAgentRunner.run(fileTask(), hands, Script(listOf(dl)), log = { logs += it }, verifier = WebMissionVerifier(probe))
        assertTrue(r is WebAgentResult.Success)
        assertTrue((r as WebAgentResult.Success).summary.contains("already downloaded"))
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] Duplicate skip") })
    }

    @Test fun emptyOrHtmlKeyIsRejectedThenAGoodKeyPasses() = runBlocking {
        val hands = Hands(page, ArrayDeque())
        val brain = Script(listOf(
            AgentAction(ActionType.EXTRACT_DATA, extractedValue = "<div><b>KEY</b></div>", reason = "x"),
            AgentAction(ActionType.EXTRACT_DATA, extractedValue = "ABCD-1234", reason = "key found")))
        val r = WebAgentRunner.run(fileTask(TargetType.KEY), hands, brain, verifier = WebMissionVerifier(probe))
        assertEquals("ABCD-1234", (r as WebAgentResult.Success).dataOrPath)
        assertTrue(brain.seen.last().any { it.startsWith("RESULT_REJECTED(") })
    }

    @Test fun dataAnswersCarryTheFullPageText() = runBlocking {
        val hands = Hands(page, ArrayDeque(), full = "Last date 5 Jan\nEligibility: graduate\nFee: 100")
        val brain = Script(listOf(AgentAction(ActionType.DONE, extractedValue = "Summary here", reason = "done")))
        val r = WebAgentRunner.run(fileTask(TargetType.DATA), hands, brain, verifier = WebMissionVerifier(probe)) as WebAgentResult.Success
        assertTrue(r.dataOrPath!!.startsWith("Summary here"))
        assertTrue(r.dataOrPath!!.contains("Eligibility: graduate"))
        val key = WebAgentRunner.run(fileTask(TargetType.KEY), hands, Script(listOf(AgentAction(ActionType.EXTRACT_DATA, extractedValue = "K-1", reason = "k"))), verifier = WebMissionVerifier(probe)) as WebAgentResult.Success
        assertEquals("K-1", key.dataOrPath)                      // a KEY stays exactly the key
    }

    @Test fun withoutAVerifierBehaviourIsUnchanged() = runBlocking {
        val hands = Hands(page, ArrayDeque(listOf(DownloadOutcome("u", "/f/app.apk", true))))
        val r = WebAgentRunner.run(fileTask(), hands, Script(listOf(dl)))
        assertEquals("/f/app.apk", (r as WebAgentResult.Success).dataOrPath)
        assertFalse(r.summary.isEmpty())
    }
}
