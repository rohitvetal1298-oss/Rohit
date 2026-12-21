package com.amit.ai

import android.content.Intent
import android.os.Build
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "AmitAI"

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    // Cold start from "Share to AmitAI": park the payload for JS, which calls
    // AmitAssistant.consumeShare() as soon as the chat screen mounts.
    ShareIntake.capture(this, intent)
    showOverLockIfSummoned(intent)
    if (intent?.getBooleanExtra("amit_voice", false) == true) {
      @Suppress("DEPRECATION")
      overridePendingTransition(0, 0)
    }
  }

  /**
   * Woken by "Hey Jarvis" with the screen off: appear over the lock screen and
   * switch the screen on, like an incoming call. Cleared again in onStop so
   * normal launches never show the app over the lock screen.
   */
  private fun showOverLockIfSummoned(i: Intent?) {
    if (i?.getBooleanExtra("amit_voice", false) != true) return
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    }
  }

  override fun onStop() {
    super.onStop()
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(false)
      setTurnScreenOn(false)
    }
  }

  private var resumed = false

  override fun onPause() {
    resumed = false
    super.onPause()
  }

  override fun onResume() {
    super.onResume()
    resumed = true
    // The app is on screen: the full-screen "incoming call" card has done its job.
    WakeWordService.cancelLaunchNotice(this)
    // ...and the only moment Android lets a mic service start cleanly.
    WakeWordService.ensureRunning(this)
    // Woken by "Hey Jarvis": now that the screen is really showing, tell JS.
    // (The flag is read, not consumed; JS consumes it so it opens exactly once.)
    if (AssistantBus.peekPendingWake()) AssistantBus.emit("AmitAssistantWake", "phrase", "resume")
  }

  /** Bubble / wake word / share while the app is already alive. */
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    showOverLockIfSummoned(intent)

    if (intent.getBooleanExtra("amit_voice", false)) {
      @Suppress("DEPRECATION")
      overridePendingTransition(0, 0)
      AssistantBus.markWake()
      // Already on screen: no onResume will follow. Otherwise onResume announces it.
      if (resumed) AssistantBus.emit("AmitAssistantWake", "phrase", "intent")
    }
    if (ShareIntake.capture(this, intent)) {
      // The event is only a nudge; the payload itself is pulled by consumeShare
      // so a slow JS bridge cannot lose it.
      AssistantBus.emit("AmitShared", "kind", intent.action ?: "share")
    }
  }

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)
}
