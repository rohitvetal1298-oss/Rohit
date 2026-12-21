package com.amit.ai.automation

import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The safety rules, tested as pure functions.
 *
 * These are the checks that stop a tap before it happens. They are plain
 * string/regex logic on purpose so they can be proven here without a phone.
 */
class AutomationPolicyTest {

    private fun sensitive(pkg: String, texts: List<String>, password: Boolean = false) =
        AutomationPolicy.screenSensitivity(pkg, texts, password)

    @Test
    fun passwordFieldDoesNotBlockWholeScreen() {
        // The field itself is still refused at element level; the screen is not.
        assertNull(sensitive("com.whatsapp", listOf("Chats"), password = true))
    }

    @Test
    fun cardAndUpiPinEntryScreensBlock() {
        assertNotNull(sensitive("com.example.shop", listOf("CVV")))
        assertNotNull(sensitive("com.example.shop", listOf("UPI PIN")))
        assertNotNull(sensitive("com.example.shop", listOf("Card number")))
    }

    @Test
    fun adsAndChatsMentioningOtpOrPayDoNotBlock() {
        assertNull(sensitive("com.android.chrome", listOf("Stock tips", "Pay now", "Open demat account", "OTP")))
        assertNull(sensitive("com.whatsapp", listOf("Your OTP is 1234")))
    }

    @Test
    fun financialAppsBlockByPackage() {
        assertNotNull(sensitive("com.phonepe.app", emptyList()))
        assertNotNull(sensitive("com.sbi.bank", listOf("Home")))
    }

    @Test
    fun permissionScreensBlockButSettingsAndSystemUiDoNot() {
        assertNotNull(sensitive("com.android.permissioncontroller", emptyList()))
        assertNull(sensitive("com.android.systemui", emptyList()))
        assertNull(sensitive("com.android.settings", emptyList()))
    }

    @Test
    fun ordinaryScreensAreAllowed() {
        assertNull(sensitive("com.google.android.youtube", listOf("Search", "Home", "Shorts")))
        assertNull(sensitive("com.whatsapp", listOf("Riya", "Type a message")))
    }

    @Test
    fun onlyMoneyTapsNeedConfirmation() {
        assertNotNull(AutomationPolicy.riskyKeyword("Pay now"))
        assertNotNull(AutomationPolicy.riskyKeyword("Buy"))
        assertNotNull(AutomationPolicy.riskyKeyword("Transfer"))
        assertNull(AutomationPolicy.riskyKeyword("Send"))
        assertNull(AutomationPolicy.riskyKeyword("Delete"))
        assertNull(AutomationPolicy.riskyKeyword("Allow"))
        assertNull(AutomationPolicy.riskyKeyword("Search"))
        assertNull(AutomationPolicy.riskyKeyword("Play"))
    }
}
