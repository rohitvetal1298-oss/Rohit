package com.amit.ai.webagent

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class GeminiLadderTest {
    private var clock = 1_000_000L
    private val cd = PairCooldowns { clock }
    private val logs = ArrayList<String>()
    private fun ladder(keys: Int, vararg models: String) = GeminiLadder(keys, models.toList(), cd) { logs += it }
    private val ok = GeminiReply.Ok("{}")

    @Test fun a429RestsOnlyThatKeyAndModelPairAndTheNextKeyAnswersOnTheSameModel() = runBlocking {
        val calls = ArrayList<String>()
        val text = ladder(3, "m1", "m2").call { k, m ->
            calls += "$k/$m"
            if (k == 0) GeminiReply.Http(429, "RESOURCE_EXHAUSTED") else ok
        }
        assertEquals("{}", text)
        assertEquals(listOf("0/m1", "1/m1"), calls)
        assertEquals(45_000L, cd.remainingMs(0, "m1"))
        assertEquals(0L, cd.remainingMs(0, "m2"))                       // the same key is fine on another model
        assertEquals(0L, cd.remainingMs(1, "m1"))
        assertEquals(listOf(PairCooldowns.Event(0, "m1", 429, 45_000L)), cd.events)
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] Key/model switch | key#0 model=m1 HTTP 429") })
    }

    @Test fun a503RestsTwentySecondsAndTwoBusyKeysFastSwitchToTheNextModel() = runBlocking {
        val calls = ArrayList<String>()
        ladder(4, "m1", "m2").call { k, m ->
            calls += "$k/$m"
            if (m == "m1") GeminiReply.Http(503, "overloaded") else ok
        }
        assertEquals(listOf("0/m1", "1/m1", "0/m2"), calls)             // the 3rd and 4th key were never tried on busy m1
        assertEquals(20_000L, cd.remainingMs(0, "m1"))
        assertEquals(20_000L, cd.remainingMs(1, "m1"))
        assertEquals(0L, cd.remainingMs(2, "m1"))
        assertTrue(logs.any { it.startsWith("[JarvisWebAgent] Model switch | m1 is busy on 2 keys") })
    }

    @Test fun aSingleKeyThatIsBusyMovesToTheNextModelAfterItsOneAttempt() = runBlocking {
        val calls = ArrayList<String>()
        ladder(1, "m1", "m2").call { k, m -> calls += "$k/$m"; if (m == "m1") GeminiReply.Http(503, "") else ok }
        assertEquals(listOf("0/m1", "0/m2"), calls)
    }

    @Test fun cooldownsAreRespectedAndExpire() = runBlocking {
        cd.seed("m1", listOf(30_000L, 0L))
        val calls = ArrayList<String>()
        ladder(2, "m1").call { k, m -> calls += "$k/$m"; ok }
        assertEquals(listOf("1/m1"), calls)                             // key 0 is still resting on m1
        clock += 30_001
        calls.clear()
        ladder(2, "m1").call { k, m -> calls += "$k/$m"; ok }
        assertEquals(listOf("0/m1"), calls)
    }

    @Test fun aRejectedKeyRestsAnHourOnEveryModelAndAMissingModelRestsOnEveryKey() = runBlocking {
        ladder(2, "m1", "m2").call { k, m -> if (k == 0) GeminiReply.Http(403, "API_KEY_INVALID") else ok }
        assertEquals(3_600_000L, cd.remainingMs(0, "m1"))
        assertEquals(3_600_000L, cd.remainingMs(0, "m2"))
        val cd2 = PairCooldowns { clock }
        GeminiLadder(2, listOf("gone", "m2"), cd2).call { _, m -> if (m == "gone") GeminiReply.Http(404, "NOT_FOUND") else ok }
        assertEquals(600_000L, cd2.remainingMs(0, "gone"))
        assertEquals(600_000L, cd2.remainingMs(1, "gone"))
    }

    @Test fun aRealRequestErrorIsNotRetriedAcrossKeys() = runBlocking {
        try {
            ladder(2, "m1").call { _, _ -> GeminiReply.Http(400, "bad request") }
            fail("expected BrainException")
        } catch (e: BrainException) { assertEquals(400, e.status) }
    }

    @Test fun whenEverythingIsCoolingTheErrorSaysHowLong() = runBlocking {
        try {
            ladder(1, "m1").call { _, _ -> GeminiReply.Http(429, "") }
            fail("expected BrainException")
        } catch (e: BrainException) {
            assertTrue(e.message, e.message!!.contains("cooling down"))
            assertTrue(e.message, e.message!!.contains("45s"))
        }
    }

    @Test fun networkErrorsJustTryTheNextKeyWithoutCooldown() = runBlocking {
        val calls = ArrayList<String>()
        ladder(2, "m1").call { k, m -> calls += "$k/$m"; if (k == 0) GeminiReply.Net("timeout") else ok }
        assertEquals(listOf("0/m1", "1/m1"), calls)
        assertTrue(cd.events.isEmpty())
    }

    @Test fun a429RestsForGooglesHintOrThirtyMinutesForADailyLimit() = runBlocking {
        ladder(2, "m1").call { k, _ -> if (k == 0) GeminiReply.Http(429, "{\"message\":\"Please retry in 1m5.5s.\"}") else ok }
        assertEquals(65_500L, cd.remainingMs(0, "m1"))
        val cd2 = PairCooldowns { clock }
        GeminiLadder(2, listOf("m1"), cd2).call { k, _ -> if (k == 0) GeminiReply.Http(429, "quotaId: GenerateRequestsPerDayPerProjectPerModel-FreeTier") else ok }
        assertEquals(1_800_000L, cd2.remainingMs(0, "m1"))
        assertEquals(34_000L, GeminiLadder.retryHintMs("\"retryDelay\": \"34s\""))
        assertEquals(45_000L, GeminiLadder.rest429Ms("quota exceeded"))
    }

    @Test fun aPlain403RestsOnlyThatPairAndLeavesTheKeyUsableOnOtherModels() = runBlocking {
        val seen = ArrayList<String>()
        ladder(1, "m1", "m2").call { k, m -> seen += "$k/$m"; if (m == "m1") GeminiReply.Http(403, "PERMISSION_DENIED") else ok }
        assertEquals(listOf("0/m1", "0/m2"), seen)
        assertEquals(600_000L, cd.remainingMs(0, "m1"))
        assertEquals(0L, cd.remainingMs(0, "m2"))
    }

    @Test fun parseModelsKeepsOrderAndDropsJunk() {
        assertEquals(listOf("gemini-2.5-flash", "gemini-2.0-flash"),
            GeminiLadder.parseModels(listOf(" Gemini-2.5-Flash ", "models/gemini-2.0-flash", "bad name!", "", "gemini-2.5-flash")))
        assertFalse(GeminiLadder.parseModels(listOf("")).isNotEmpty())
    }
}
