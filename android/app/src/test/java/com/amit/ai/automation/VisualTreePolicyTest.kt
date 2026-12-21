package com.amit.ai.automation

import org.junit.Assert.*
import org.junit.Test

class VisualTreePolicyTest {
    @Test fun capturesOnlyVisibleEnabledClickableNonEditableControls() {
        assertTrue(VisualTreePolicy.isCapturableNode(true, true, true, false, false, "Profile"))
        assertFalse(VisualTreePolicy.isCapturableNode(true, false, true, false, false, "Profile"))
        assertFalse(VisualTreePolicy.isCapturableNode(true, true, false, false, false, "Profile"))
        assertFalse(VisualTreePolicy.isCapturableNode(true, true, true, true, false, "Search query"))
        assertFalse(VisualTreePolicy.isCapturableNode(true, true, true, false, true, "Password"))
    }

    @Test fun redactsEmailPhoneAndLongNumericIdentifiers() {
        assertFalse(VisualTreePolicy.sanitizeLabel("user@example.com").contains("user@example.com"))
        assertFalse(VisualTreePolicy.sanitizeLabel("Call +91 98765 43210").contains("98765 43210"))
        assertFalse(VisualTreePolicy.sanitizeLabel("Order 123456789").contains("123456789"))
    }

    @Test fun rejectsSensitiveFieldLabels() {
        assertEquals("", VisualTreePolicy.sanitizeLabel("Password"))
        assertEquals("", VisualTreePolicy.sanitizeLabel("OTP"))
        assertEquals("", VisualTreePolicy.sanitizeLabel("CVV"))
    }

    @Test fun fingerprintNeverIncludesEditableOrPasswordValues() {
        assertEquals("sensitive-node", VisualTreePolicy.fingerprintMaterial(
            "private search query", "", "EditText", "id/search", true, true, false))
        assertEquals("sensitive-node", VisualTreePolicy.fingerprintMaterial(
            "123456", "", "EditText", "id/pin", true, false, true))
    }

    @Test fun fingerprintRedactsPersonalDataAndIgnoresGeometry() {
        val material = VisualTreePolicy.fingerprintMaterial(
            "Contact user@example.com", "Call +91 98765 43210", "Button", "id/contact", true, false, false)
        assertFalse(material.contains("user@example.com"))
        assertFalse(material.contains("98765 43210"))
        assertFalse(material.contains("123,456"))
    }

    @Test fun screenReadingNeverExposesEditableOrPasswordContents() {
        assertEquals("", VisualTreePolicy.safeVisibleText("private search query", editable = true, password = false))
        assertEquals("", VisualTreePolicy.safeVisibleText("secret123", editable = false, password = true))
        assertEquals("Contact [redacted]", VisualTreePolicy.safeVisibleText(
            "Contact user@example.com", editable = false, password = false))
        assertEquals("Call [redacted]", VisualTreePolicy.safeVisibleText(
            "Call +91 98765 43210", editable = false, password = false))
    }


    @Test fun hintsKeepSafePlaceholdersButRedactPiiAndPasswordMetadata() {
        assertEquals("Search", VisualTreePolicy.safeHint("Search", password = false))
        assertFalse(VisualTreePolicy.safeHint("user@example.com", password = false).contains("user@example.com"))
        assertFalse(VisualTreePolicy.safeHint("Call +91 98765 43210", password = false).contains("98765 43210"))
        assertEquals("", VisualTreePolicy.safeHint("Password", password = true))
    }

    @Test fun validatesScreenAndTransitionNames() {
        assertTrue(VisualTreePolicy.isValidScreenName("Amazon Home"))
        assertFalse(VisualTreePolicy.sanitizeLabel("user@example.com").contains("user@example.com"))
        assertFalse(VisualTreePolicy.isValidScreenName(" "))
        assertFalse(VisualTreePolicy.isValidScreenName("x".repeat(81)))
        assertTrue(VisualTreePolicy.isValidTransitionLabel("Profile"))
        assertFalse(VisualTreePolicy.isValidTransitionLabel(" "))
    }
}
