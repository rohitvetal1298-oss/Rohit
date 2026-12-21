package com.amit.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SpeechGateTest {
    @Test
    fun silenceNeverReachesTheRecogniser() {
        val g = SpeechGate()
        repeat(50) { assertFalse(g.update(30.0, 25.0)) }
    }

    @Test
    fun speechOpensTheGateThenTailRunsOutAndItCloses() {
        val g = SpeechGate(hangoverChunks = 3)
        assertFalse(g.update(40.0, 25.0))
        assertTrue(g.update(800.0, 25.0))
        assertTrue(g.opened)
        assertTrue(g.update(30.0, 25.0)); assertFalse(g.closed)
        assertTrue(g.update(30.0, 25.0)); assertFalse(g.closed)
        assertTrue(g.update(30.0, 25.0)); assertTrue(g.closed)
        assertFalse(g.update(30.0, 25.0))
        assertFalse(g.opened)
    }

    @Test
    fun continuedSpeechKeepsTheGateOpen() {
        val g = SpeechGate(hangoverChunks = 2)
        assertTrue(g.update(500.0, 25.0))
        assertTrue(g.update(500.0, 25.0)); assertFalse(g.opened)
        assertTrue(g.update(20.0, 25.0))
        assertTrue(g.update(600.0, 25.0))
        assertTrue(g.isOpen)
    }

    @Test
    fun noisyRoomRaisesTheBar() {
        val g = SpeechGate()
        // steady TV at ~300: 350 is not clearly above it, 700 is
        assertFalse(g.update(350.0, 300.0))
        assertTrue(g.update(700.0, 300.0))
    }

    @Test
    fun anythingTheWakeGateCouldAcceptOpensTheGate() {
        // WakeGate accepts only peaks >= 150, so the gate must open at 150 in a quiet room.
        val g = SpeechGate()
        assertTrue(g.update(150.0, 20.0))
        assertEquals(true, g.opened)
    }
}
