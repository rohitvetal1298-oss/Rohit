package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MissionLogTest {
    private class MemStore : IndexStore {
        var json: String? = null
        override fun load() = json
        override fun save(json: String) { this.json = json }
    }

    private val task = WebAgentTask("https://a.test/", "get the apk", TargetType.FILE)

    @Test fun classifiesTheLogLines() {
        assertEquals("step", MissionLog.kindOf("[JarvisWebAgent] Step 2 | Action: CLICK(3)"))
        assertEquals("verify", MissionLog.kindOf("[JarvisWebAgent] Verify | file=/f ok=true | fine"))
        assertEquals("model", MissionLog.kindOf("[JarvisWebAgent] Key/model switch | key#0 model=m HTTP 429"))
        assertEquals("model", MissionLog.kindOf("[JarvisWebAgent] Model switch | m is busy"))
        assertEquals("popup", MissionLog.kindOf("[JarvisWebAgent] Popup drop | empty | no url"))
        assertEquals("redirect", MissionLog.kindOf("[JarvisWebAgent] Redirect | https://b.test/"))
        assertEquals("handoff", MissionLog.kindOf("[JarvisWebAgent] Handoff | paused"))
        assertEquals("apk", MissionLog.kindOf("[JarvisWebAgent] APK gate | BEFORE download"))
        assertEquals("duplicate", MissionLog.kindOf("[JarvisWebAgent] Duplicate skip | same URL"))
        assertEquals("info", MissionLog.kindOf("something else"))
    }

    @Test fun recordsAMissionAndSavesItWithVerificationStatus() {
        val store = MemStore()
        val log = MissionLog(store)
        log.begin(task, now = 1000)
        log.note("[JarvisWebAgent] Redirect | https://b.test/", now = 1100)
        log.note("[JarvisWebAgent] Key/model switch | key#0 model=m HTTP 429 -> cooldown 45s", now = 1200)
        log.note("[JarvisWebAgent] Verify | file=/f/app.pdf ok=false | HTML page", now = 1300)
        log.note("[JarvisWebAgent] Verify | file=/f/app.pdf ok=true | looks fine", now = 1400)
        log.end(WebAgentResult.Success("File downloaded.", "/f/app.pdf", "https://a.test/"), now = 5000)
        val m = MissionRecord.fromJson(org.json.JSONArray(store.json).getJSONObject(0))
        assertEquals("success", m.status)
        assertEquals("passed", m.verification)          // the LAST verifier line wins
        assertEquals(5000L, m.finishedAt)
        assertTrue(m.events.any { it.kind == "redirect" && it.text.startsWith("Redirect | https://b.test/") })
        assertTrue(m.events.any { it.kind == "model" })
        assertTrue(m.finalText.contains("/f/app.pdf"))
    }

    @Test fun noteWithoutAMissionIsIgnoredAndRunningMissionIsListed() {
        val log = MissionLog(MemStore())
        log.note("[JarvisWebAgent] Step 1 | x")                       // no crash
        log.begin(task, now = 1)
        assertEquals("running", org.json.JSONArray(log.listJson()).getJSONObject(0).getString("status"))
    }

    @Test fun keepsOnlyTheNewestMissionsAndCapsEvents() {
        val log = MissionLog(MemStore(), maxMissions = 2, maxEvents = 5)
        for (i in 1..3) {
            log.begin(task.copy(userGoal = "goal$i"), now = i * 100L)
            repeat(20) { log.note("[JarvisWebAgent] Step $it | x") }
            log.end(WebAgentResult.Failure("nope"), now = i * 100L + 50)
        }
        val arr = org.json.JSONArray(log.listJson())
        assertEquals(2, arr.length())
        assertEquals("goal3", arr.getJSONObject(0).getString("goal"))    // newest first
        assertTrue(arr.getJSONObject(0).getJSONArray("events").length() <= 6)  // 5 capped + the final "Finished" line
    }

    @Test fun deduplicatesExactAndNearIdenticalMissionLogRowsButKeepsLaterDistinctRuns() {
        fun row(id: String, finished: Long, goal: String = "get the apk", result: String = "done") =
            MissionRecord(id, finished - 1000, "https://a.test/", goal, "FILE", "success", "passed", result, finished)
        val rows = dedupeMissionRecords(listOf(
            row("new", 200_000), row("old", 150_000), row("same-id", 100_000), row("same-id", 90_000),
            row("different", 400_000, goal = "another goal"),
        ))
        assertEquals(listOf("different", "new"), rows.map { it.id })
    }

    @Test fun cancelledAndClear() {
        val store = MemStore()
        val log = MissionLog(store)
        log.begin(task, now = 1)
        log.endCancelled(now = 2)
        assertEquals("cancelled", org.json.JSONArray(log.listJson()).getJSONObject(0).getString("status"))
        log.clear()
        assertEquals(0, org.json.JSONArray(log.listJson()).length())
    }
}
