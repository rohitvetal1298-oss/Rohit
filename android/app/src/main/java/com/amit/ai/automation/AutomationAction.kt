package com.amit.ai.automation

/**
 * One thing the automation engine can be asked to do.
 *
 * Every action is a plain data class with already-validated arguments: the
 * React Native module validates and clamps first (so a bad arg never reaches
 * the phone's UI tree), then hands one of these to AutomationManager.
 *
 * Keeping the action list as sealed classes means `when` blocks in the manager
 * are exhaustive — adding a tool without handling it is a compile error, not a
 * silent no-op at runtime.
 */
sealed class AutomationAction {

    /** Stable tool name, also what the agent sees in the result envelope. */
    abstract val name: String

    /**
     * Launch an app by package, optionally through one of its own deep links.
     * Intents first — the accessibility tree is only used when a real tap is
     * needed, never to navigate to an app we can start directly.
     */
    data class OpenApp(val packageName: String, val uri: String? = null) : AutomationAction() {
        override val name = "open_app"
    }

    /**
     * Open a web link (or any absolute URI) straight away with an ACTION_VIEW
     * intent. No screen reading, no settling: it returns as soon as the target
     * window is in front. `packageName` forces a specific app/browser.
     */
    data class OpenUrl(val url: String, val packageName: String? = null) : AutomationAction() {
        override val name = "open_url"
    }

    object GetForegroundApp : AutomationAction() {
        override val name = "get_foreground_app"
    }

    data class ListInstalledApps(val query: String? = null, val limit: Int = 400) :
        AutomationAction() {
        override val name = "list_installed_apps"
    }

    data class GetScreenContent(val limit: Int = 80) : AutomationAction() {
        override val name = "get_screen_content"
    }

    /**
     * Full, untruncated visible text of the foreground ChatGPT app, in reading
     * order. Used by Talk AI to capture a whole reply; refused for any other app.
     */
    object GetScreenText : AutomationAction() {
        override val name = "get_screen_text"
    }

    data class FindElement(val text: String?, val contentDescription: String?) :
        AutomationAction() {
        override val name = "find_element"
    }

    data class GetClickableElements(val limit: Int = 40) : AutomationAction() {
        override val name = "get_clickable_elements"
    }

    data class TapElement(val text: String?, val contentDescription: String?) :
        AutomationAction() {
        override val name = "tap_element"
    }

    /** Locate and execute only a uniquely identified, ad-context Skip control. */
    object SkipAd : AutomationAction() {
        override val name = "skip_ad"
    }

    /** `submit` presses the keyboard's action key (or the search button) after typing. */
    data class TypeText(val text: String, val submit: Boolean = false) : AutomationAction() {
        override val name = "type_text"
    }

    /** direction: up | down | left | right (forward/backward accepted as aliases). */
    data class ScrollScreen(val direction: String) : AutomationAction() {
        override val name = "scroll_screen"
    }

    /** Tap (or long-press) exact screen pixels. For controls with no accessibility label. */
    data class TapAt(val x: Int, val y: Int, val longPress: Boolean = false) : AutomationAction() {
        override val name = "tap_at"
    }

    /**
     * Read the screen and NUMBER every tappable element 1..N (reading order).
     * `tap_index` then names one of those numbers instead of guessing pixels.
     */
    data class GetScreenMarks(val limit: Int = 60) : AutomationAction() {
        override val name = "get_screen_marks"
    }

    /**
     * Tap element [index] of the last get_screen_marks list. The element is
     * re-found on the live screen first; if it is gone nothing is tapped.
     */
    data class TapIndex(val index: Int, val longPress: Boolean = false) : AutomationAction() {
        override val name = "tap_index"
    }

    /** home | recents | notifications | quick_settings */
    data class SystemButton(val which: String) : AutomationAction() {
        override val name = "system_button"
    }

    /** Visible text boxes with the instruction text above each one. */
    object ListInputFields : AutomationAction() {
        override val name = "list_input_fields"
    }

    /** Fill several visible text boxes at once: (index from list_input_fields, text). */
    data class FillFields(val entries: List<Pair<Int, String>>) : AutomationAction() {
        override val name = "fill_fields"
    }

    /** Start / stop recording tap_index steps as a zero-AI playbook (UiFingerprintPolicy). */
    data class PlaybookRecord(val flow: String, val start: Boolean) : AutomationAction() {
        override val name = "playbook_record"
    }

    /** Replay a recorded flow from [fromStep] by re-finding each fingerprint on the live screen. No model call. */
    data class PlaybookReplay(val flow: String, val fromStep: Int = 0) : AutomationAction() {
        override val name = "playbook_replay"
    }

    /**
     * Self-heal ONE drifted step: [markIndex] is the element of the last get_screen_marks list that is the
     * new version of the step's control. markIndex 0 = give up (counts as a failed run).
     */
    data class PlaybookHeal(val flow: String, val stepIndex: Int, val markIndex: Int) : AutomationAction() {
        override val name = "playbook_heal"
    }

    object PlaybookList : AutomationAction() {
        override val name = "playbook_list"
    }

    object PressBack : AutomationAction() {
        override val name = "press_back"
    }

    object GetStatus : AutomationAction() {
        override val name = "get_automation_status"
    }

    object Stop : AutomationAction() {
        override val name = "stop_automation"
    }

    data class RequestConfirmation(val description: String, val timeoutMs: Long) :
        AutomationAction() {
        override val name = "request_user_confirmation"
    }
}
