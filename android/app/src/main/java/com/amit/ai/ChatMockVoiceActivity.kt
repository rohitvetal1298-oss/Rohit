package com.amit.ai

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Native "Live Voice Mode" screen for the local ChatMock proxy.
 *
 * MainActivity in this project is a ReactActivity (its UI is React Native), so the
 * TextView/Button UI lives here instead and is opened from JS via
 * NativeModules.ChatMockVoice.open() (see ChatMockVoiceModule), or from a terminal:
 *   adb shell am start -n com.amit.ai/.ChatMockVoiceActivity
 *
 * Views are built in code so there is no layout XML or theme dependency to keep in sync.
 */
class ChatMockVoiceActivity : ComponentActivity(), ChatMockVoiceAssistant.Listener {

  private lateinit var assistant: ChatMockVoiceAssistant
  private lateinit var statusView: TextView
  private lateinit var chatView: TextView
  private lateinit var chatScroll: ScrollView
  private lateinit var micButton: Button
  private lateinit var handsFree: SwitchCompat

  private val chat = SpannableStringBuilder()
  /** Start offset of the live "partial" user line while the user is speaking, or -1. */
  private var livePartialStart = -1

  private var startAfterPermission = false

  private val permissionLauncher =
      registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
          if (startAfterPermission) assistant.onMicTapped()
        } else {
          showStatus(ChatMockVoiceAssistant.State.ERROR, "Mic permission zaroori hai")
          appendLine("⚠ Microphone permission deny hui. Settings mein allow karein.", COLOR_ERROR)
        }
        startAfterPermission = false
      }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    setContentView(buildUi())
    assistant = ChatMockVoiceAssistant(this, this)
    showStatus(ChatMockVoiceAssistant.State.IDLE)
  }

  override fun onStop() {
    super.onStop()
    // The mic and the TTS must not keep running behind another app.
    assistant.stop()
  }

  override fun onDestroy() {
    assistant.release()
    super.onDestroy()
  }

  // ---- UI --------------------------------------------------------------------------------

  private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

  private fun buildUi(): LinearLayout {
    val root =
        LinearLayout(this).apply {
          orientation = LinearLayout.VERTICAL
          setBackgroundColor(COLOR_BG)
          setPadding(dp(16), dp(16), dp(16), dp(16))
        }
    // Edge-to-edge is enforced on recent Android: keep content clear of the system bars.
    ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
      val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
      v.setPadding(dp(16) + bars.left, dp(16) + bars.top, dp(16) + bars.right, dp(16) + bars.bottom)
      insets
    }

    statusView =
        TextView(this).apply {
          textSize = 18f
          typeface = Typeface.DEFAULT_BOLD
          gravity = Gravity.CENTER
          setPadding(dp(12), dp(10), dp(12), dp(10))
        }
    root.addView(statusView, LinearLayout.LayoutParams(MATCH, WRAP))

    chatView =
        TextView(this).apply {
          textSize = 16f
          setTextColor(COLOR_TEXT)
          setLineSpacing(0f, 1.15f)
          setTextIsSelectable(true)
          setPadding(dp(8), dp(8), dp(8), dp(8))
        }
    chatScroll =
        ScrollView(this).apply {
          isFillViewport = true
          background = GradientDrawable().apply {
            setColor(COLOR_PANEL)
            cornerRadius = dp(12).toFloat()
          }
          addView(chatView, ViewGroup.LayoutParams(MATCH, WRAP))
        }
    root.addView(
        chatScroll,
        LinearLayout.LayoutParams(MATCH, 0, 1f).apply { setMargins(0, dp(8), 0, dp(8)) })

    handsFree =
        SwitchCompat(this).apply {
          text = "Hands-free mode (bolne ke baad khud sunna shuru)"
          setTextColor(COLOR_TEXT)
          setOnCheckedChangeListener { _, checked -> assistant.continuousMode = checked }
        }
    root.addView(handsFree, LinearLayout.LayoutParams(MATCH, WRAP))

    micButton =
        Button(this).apply {
          text = "🎤  Tap to talk"
          textSize = 18f
          isAllCaps = false
          setTextColor(Color.WHITE)
          background = GradientDrawable().apply {
            setColor(COLOR_ACCENT)
            cornerRadius = dp(28).toFloat()
          }
          setOnClickListener { onMicClicked() }
        }
    root.addView(
        micButton,
        LinearLayout.LayoutParams(MATCH, dp(56)).apply { setMargins(0, dp(12), 0, 0) })

    return root
  }

  private fun onMicClicked() {
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED) {
      assistant.onMicTapped()
    } else {
      startAfterPermission = true
      permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
    }
  }

  // ---- ChatMockVoiceAssistant.Listener (all on the main thread) --------------------------

  override fun onState(state: ChatMockVoiceAssistant.State) {
    showStatus(state)
    // A partial line that never became a final result (no match / timeout) must not linger.
    if ((state == ChatMockVoiceAssistant.State.IDLE || state == ChatMockVoiceAssistant.State.ERROR) &&
        livePartialStart >= 0) {
      removeLivePartial()
      render()
    }
  }

  override fun onPartialUserText(text: String) {
    removeLivePartial()
    livePartialStart = chat.length
    appendStyled("🗣 $text\n", COLOR_USER_PARTIAL, italic = true)
  }

  override fun onUserText(text: String) {
    removeLivePartial()
    appendStyled("🗣 Aap: ", COLOR_USER, bold = true)
    appendStyled("$text\n", COLOR_TEXT)
    appendStyled("🤖 AI: ", COLOR_AI, bold = true)
    render()
  }

  override fun onAssistantDelta(delta: String) {
    appendStyled(delta, COLOR_TEXT)
  }

  override fun onAssistantDone(fullText: String) {
    appendStyled("\n\n", COLOR_TEXT)
  }

  override fun onError(message: String) {
    removeLivePartial()
    appendLine("\n⚠ $message\n", COLOR_ERROR)
    showStatus(ChatMockVoiceAssistant.State.ERROR, "Error")
  }

  override fun onWarning(message: String) {
    appendLine("ℹ $message\n", COLOR_WARN)
  }

  // ---- rendering helpers -----------------------------------------------------------------

  private fun showStatus(s: ChatMockVoiceAssistant.State, labelOverride: String? = null) {
    val (label, color) =
        when (s) {
          ChatMockVoiceAssistant.State.IDLE -> "Idle — mic tap karein" to COLOR_MUTED
          ChatMockVoiceAssistant.State.LISTENING -> "Listening…" to COLOR_LISTEN
          ChatMockVoiceAssistant.State.THINKING -> "Thinking…" to COLOR_WARN
          ChatMockVoiceAssistant.State.SPEAKING -> "Speaking…" to COLOR_AI
          ChatMockVoiceAssistant.State.ERROR -> "Error" to COLOR_ERROR
        }
    statusView.text = labelOverride ?: label
    statusView.setTextColor(color)
    micButton.text =
        when (s) {
          ChatMockVoiceAssistant.State.LISTENING -> "⏹  Done speaking"
          ChatMockVoiceAssistant.State.THINKING,
          ChatMockVoiceAssistant.State.SPEAKING -> "✋  Interrupt & talk"
          else -> "🎤  Tap to talk"
        }
  }

  private fun removeLivePartial() {
    if (livePartialStart in 0..chat.length) {
      chat.delete(livePartialStart, chat.length)
    }
    livePartialStart = -1
  }

  private fun appendLine(text: String, color: Int) {
    appendStyled(text + "\n", color)
  }

  private fun appendStyled(text: String, color: Int, bold: Boolean = false, italic: Boolean = false) {
    val start = chat.length
    chat.append(text)
    chat.setSpan(ForegroundColorSpan(color), start, chat.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    if (bold || italic) {
      val style =
          when {
            bold && italic -> Typeface.BOLD_ITALIC
            bold -> Typeface.BOLD
            else -> Typeface.ITALIC
          }
      chat.setSpan(StyleSpan(style), start, chat.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }
    render()
  }

  private fun render() {
    chatView.text = chat
    chatScroll.post { chatScroll.fullScroll(ScrollView.FOCUS_DOWN) }
  }

  private companion object {
    const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
    const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
    val COLOR_BG = Color.parseColor("#0F1115")
    val COLOR_PANEL = Color.parseColor("#181B21")
    val COLOR_TEXT = Color.parseColor("#E8EAED")
    val COLOR_MUTED = Color.parseColor("#9AA0A6")
    val COLOR_ACCENT = Color.parseColor("#3D6AFF")
    val COLOR_USER = Color.parseColor("#8AB4F8")
    val COLOR_USER_PARTIAL = Color.parseColor("#7F8793")
    val COLOR_AI = Color.parseColor("#81C995")
    val COLOR_LISTEN = Color.parseColor("#F28B82")
    val COLOR_WARN = Color.parseColor("#FDD663")
    val COLOR_ERROR = Color.parseColor("#F28B82")
  }
}
