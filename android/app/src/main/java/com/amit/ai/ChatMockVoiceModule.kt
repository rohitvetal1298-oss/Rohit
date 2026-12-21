package com.amit.ai

import android.content.Intent
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** JS: NativeModules.ChatMockVoice.open() opens the native ChatMock live-voice screen. */
class ChatMockVoiceModule(private val ctx: ReactApplicationContext) :
    ReactContextBaseJavaModule(ctx) {

  override fun getName(): String = "ChatMockVoice"

  @ReactMethod
  fun open() {
    val activity = reactApplicationContext.currentActivity
    val intent = Intent(ctx, ChatMockVoiceActivity::class.java)
    if (activity != null) {
      activity.startActivity(intent)
    } else {
      ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }
}
