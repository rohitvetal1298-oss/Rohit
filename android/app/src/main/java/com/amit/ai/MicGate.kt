package com.amit.ai

/**
 * Microphone arbitration.
 *
 * Android has one mic: whoever holds the AudioRecord wins, and Google's speech
 * service reports "cannot record" when the wake-word listener has it. So the
 * wake listener yields the mic whenever the app is on screen (the user can tap
 * the mic themselves) or while Google's recogniser is active.
 */
object MicGate {
    @Volatile
    var appVisible: Boolean = false

    @Volatile
    var sttActive: Boolean = false

    /** A voice call (VoiceCallService) is running, even with the app in the background. */
    @Volatile
    var callActive: Boolean = false

    /**
     * "Ruko" (hold) is on: the call's own recogniser has let go of the mic and
     * the wake-word engine (Vosk) listens for "Jarvis" to end the hold. This
     * overrides every other block above, because nobody else is using the mic.
     */
    @Volatile
    var holdListen: Boolean = false

    val blocked: Boolean
        get() = appVisible || sttActive || callActive
}
