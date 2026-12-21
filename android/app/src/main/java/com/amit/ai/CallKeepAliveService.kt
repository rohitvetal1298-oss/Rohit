package com.amit.ai

import android.content.Intent
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig

/**
 * Keeps React Native's JS timers running while Voice mode is in the background.
 *
 * Why: when the Activity pauses, React Native stops firing setTimeout /
 * setInterval (unless a headless JS task is running). Voice mode is a loop of
 * timers (reopen the mic, retry, watchdogs), so once the app was left it went
 * deaf and never answered, even though the call card was still showing.
 *
 * VoiceCallService starts this service with the call. The JS task
 * `AmitCallKeepAlive` (index.js → src/lib/callKeepAlive.ts) stays pending until
 * the call ends. The 6 hour timeout is only a safety net.
 */
class CallKeepAliveService : HeadlessJsTaskService() {
    override fun getTaskConfig(intent: Intent?): HeadlessJsTaskConfig? {
        return HeadlessJsTaskConfig(
            "AmitCallKeepAlive",
            Arguments.createMap(),
            6L * 60 * 60 * 1000,
            true, // also while the app is on screen
        )
    }
}
