package com.amit.ai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AmitAccessibilityTogglePolicyTest {
    private val amit = "com.amit.ai/com.amit.ai.automation.AmitAccessibilityService"
    private val talkBack = "com.google.android.marvin.talkback/com.google.android.marvin.talkback.TalkBackService"
    private val another = "com.example.reader/.ReaderAccessibilityService"

    @Test fun enablingAddsOnlyAmitAndKeepsExistingServices() {
        val result = AmitAccessibilityTogglePolicy.enable("$talkBack:$another", amit)
        assertEquals(listOf(talkBack, another, amit), result.services)
        assertTrue(result.changed)
    }

    @Test fun enablingAlreadyEnabledServiceDoesNotDuplicateIt() {
        val result = AmitAccessibilityTogglePolicy.enable("$talkBack:$amit", amit)
        assertEquals(listOf(talkBack, amit), result.services)
        assertFalse(result.changed)
    }

    @Test fun disablingRemovesOnlyAmitAndKeepsTalkBack() {
        val result = AmitAccessibilityTogglePolicy.disable("$talkBack:$amit:$another", amit)
        assertEquals(listOf(talkBack, another), result.services)
        assertTrue(result.changed)
    }

    @Test fun disablingLastServiceProducesEmptyList() {
        val result = AmitAccessibilityTogglePolicy.disable(amit, amit)
        assertTrue(result.services.isEmpty())
        assertTrue(result.changed)
    }

    @Test fun nullAndAndroidNullValuesBecomeEmptyLists() {
        assertTrue(AmitAccessibilityTogglePolicy.parse(null).isEmpty())
        assertTrue(AmitAccessibilityTogglePolicy.parse("null").isEmpty())
    }

    @Test fun shortClassNamesAreRecognizedAsSameComponent() {
        assertTrue(AmitAccessibilityTogglePolicy.contains(
            listOf("com.amit.ai/.automation.AmitAccessibilityService"), amit
        ))
    }
}
