package com.amit.ai

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class AmitVoicePackage : ReactPackage {
  override fun createNativeModules(ctx: ReactApplicationContext): List<NativeModule> =
      listOf(
          AmitVoiceModule(ctx),
          ShizukuModule(ctx),
          VoiceServerModule(ctx),
          SherpaAsrModule(ctx),
          GeminiLiveAudioModule(ctx),
          AmitAssistantModule(ctx),
          AmitSchedulerModule(ctx),
          AmitUsageModule(ctx),
          AmitLocationModule(ctx),
          AmitResearchModule(ctx),
          AmitFileShareModule(ctx),
          AmitPdfModule(ctx),
          ChatMockVoiceModule(ctx),
          // Autonomous background web agent (headless WebView + Gemini planner).
          com.amit.ai.webagent.AmitWebAgentModule(ctx),
          // Action Mode: accessibility-driven UI automation (opt-in).
          com.amit.ai.automation.AmitAutomationModule(ctx),
      )

  override fun createViewManagers(ctx: ReactApplicationContext): List<ViewManager<*, *>> =
      emptyList()
}
