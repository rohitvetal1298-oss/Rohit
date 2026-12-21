package com.amit.ai.automation

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/** Temporary, read-only service used only for an explicit ReadScreen/FindText request. */
class ScreenReaderAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile private var instance: ScreenReaderAccessibilityService? = null
        fun current(): ScreenReaderAccessibilityService? = instance
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    // Deliberately no event collection: the caller pulls the active tree for one pending task.
    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    fun activeRoot(): AccessibilityNodeInfo? = rootInActiveWindow

    override fun onUnbind(intent: Intent?): Boolean {
        if (instance === this) instance = null
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }
}
