package com.amit.ai

import kotlin.math.max

/**
 * Energy gate in front of the wake-word recogniser, to save battery.
 *
 * Running Vosk on every 200 ms buffer, including hours of silence, is what
 * drains the battery. This gate keeps the recogniser idle until a buffer is
 * clearly louder than the room, then lets it hear the speech plus a short tail
 * of silence so the utterance can finish. The microphone itself is still read
 * continuously, so nothing is missed; only the expensive decoding is skipped.
 *
 * Pure Kotlin with no Android types, so it is unit-testable.
 */
class SpeechGate(
    private val hangoverChunks: Int = 6,
    private val minRms: Double = 100.0,
    private val ratio: Double = 1.4,
) {
    private var hang = 0

    /** True for the single buffer on which quiet turned into sound. */
    var opened = false
        private set

    /** True for the single (last, silent) buffer after the tail has run out. */
    var closed = false
        private set

    val isOpen: Boolean get() = hang > 0

    /**
     * Call once per audio buffer, in order.
     * @return true if this buffer must be given to the recogniser.
     */
    fun update(rms: Double, roomFloor: Double): Boolean {
        opened = false
        closed = false
        val loud = rms >= max(minRms, roomFloor * ratio)
        if (loud) {
            if (hang == 0) opened = true
            hang = hangoverChunks
            return true
        }
        if (hang > 0) {
            hang--
            if (hang == 0) closed = true
            return true
        }
        return false
    }

    fun reset() {
        hang = 0
        opened = false
        closed = false
    }
}
