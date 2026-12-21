package com.amit.ai

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WakeGateTest {
    private val hey = """{"result":[{"conf":1.0,"word":"hey"},{"conf":1.0,"word":"jarvis"}],"text":"hey jarvis"}"""

    private fun room(g: WakeGate, level: Double) = repeat(300) { g.feed(level) }

    @Test fun quietRoomLetsTheUserThrough() {
        val g = WakeGate(); room(g, 40.0); g.resetPeak(0.0)
        repeat(5) { g.feed(1500.0) }
        assertTrue(g.accepts("strict", hey))
    }

    @Test fun tvAtTheSameLevelAsTheRoomIsIgnored() {
        val g = WakeGate(); room(g, 900.0); g.resetPeak(0.0)
        repeat(5) { g.feed(1100.0) }          // TV phrase, barely above its own average
        assertFalse(g.accepts("strict", hey))
        assertFalse(g.accepts("normal", hey))
    }

    @Test fun closeClearVoiceBeatsTheTv() {
        val g = WakeGate(); room(g, 900.0); g.resetPeak(0.0)
        repeat(5) { g.feed(2800.0) }
        assertTrue(g.accepts("strict", hey))
    }

    @Test fun unsureWordsAreRejected() {
        val g = WakeGate(); room(g, 40.0); g.resetPeak(0.0)
        repeat(5) { g.feed(1500.0) }
        val shaky = """{"result":[{"conf":1.0,"word":"hey"},{"conf":0.4,"word":"jarvis"}],"text":"hey jarvis"}"""
        assertFalse(g.accepts("strict", shaky))
    }

    @Test fun silenceNeverWakes() {
        val g = WakeGate(); room(g, 10.0); g.resetPeak(0.0)
        repeat(5) { g.feed(10.0) }
        assertFalse(g.accepts("relaxed", hey))
    }

    private val withCommand =
        """{"result":[{"conf":1.0,"word":"hey"},{"conf":0.95,"word":"jarvis"},{"conf":0.2,"word":"[unk]"},{"conf":0.1,"word":"[unk]"}],"text":"hey jarvis [unk] [unk]"}"""

    @Test fun phraseSaidWithACommandStillWakes() {
        val g = WakeGate(); room(g, 40.0); g.resetPeak(0.0)
        repeat(5) { g.feed(1500.0) }
        assertTrue(g.isWakePhrase(withCommand))
        // the unknown words have low confidence; only "hey" and "jarvis" count
        assertTrue(g.accepts("strict", withCommand))
    }

    @Test fun onlyUnknownWordsMayFollowThePhrase() {
        val g = WakeGate()
        assertTrue(g.isWakePhrase("""{"text":"hey jarvis"}"""))
        assertFalse(g.isWakePhrase("""{"text":"hey hey jarvis"}"""))
        assertFalse(g.isWakePhrase("""{"text":"[unk] hey jarvis"}"""))
        assertFalse(g.isWakePhrase("""{"text":"jarvis"}"""))
        assertFalse(g.isWakePhrase("""{"text":"hey jarvis [unk] [unk] [unk] [unk] [unk]"}""")) // a long sentence, not a command
        assertFalse(g.isWakePhrase("not json"))
    }

    @Test fun normalVoiceAtArmsLengthPassesNormalAndStrict() {
        val g = WakeGate(); room(g, 300.0); g.resetPeak(0.0)
        repeat(5) { g.feed(800.0) }            // about 2.7x a fairly noisy room
        assertTrue(g.accepts("strict", hey))
        assertTrue(g.accepts("normal", hey))
    }

    @Test fun refusalSaysWhy() {
        val g = WakeGate(); room(g, 900.0); g.resetPeak(0.0)
        repeat(5) { g.feed(1100.0) }
        assertTrue(g.explain("strict", hey).startsWith("not louder than the room"))
    }
}
