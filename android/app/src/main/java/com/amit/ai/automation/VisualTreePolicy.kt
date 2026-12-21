package com.amit.ai.automation

import java.util.Locale

/** Pure rules for safe Visual Navigation Tree capture. */
object VisualTreePolicy {
    private val email = Regex("(?i)\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b")
    private val phone = Regex("(?<!\\d)(?:\\+?\\d[\\d\\s().-]{7,}\\d)(?!\\d)")
    private val longDigits = Regex("\\b\\d{6,}\\b")

    fun isCapturableNode(visible: Boolean, clickable: Boolean, enabled: Boolean,
        editable: Boolean, password: Boolean, label: String): Boolean =
        visible && clickable && enabled && !editable && !password && sanitizeLabel(label).isNotBlank()

    fun sanitizeLabel(raw: String): String {
        val clean = raw.trim().replace(email, "[redacted]").replace(phone, "[redacted]")
            .replace(longDigits, "[redacted]").replace(Regex("\\s+"), " ").take(100)
        if (clean.lowercase(Locale.ROOT) in setOf("password", "passcode", "pin", "otp",
                "one-time password", "cvv", "security code")) return ""
        return clean
    }

    /** Text exposed to screen-reading tools: never return editable contents, and redact PII. */
    fun safeVisibleText(raw: String, editable: Boolean, password: Boolean): String =
        if (editable || password) "" else sanitizeLabel(raw)

    /**
     * A hint is placeholder metadata, not the current field value. Keep useful
     * non-sensitive hints, but never expose hints attached to password fields
     * and always run PII redaction before returning them to tools.
     */
    fun safeHint(raw: String, password: Boolean): String =
        if (password) "" else sanitizeLabel(raw)

    /** Stable, privacy-safe fingerprint material: never include field values or screen geometry. */
    fun fingerprintMaterial(text: String, description: String, className: String,
        viewId: String, clickable: Boolean, editable: Boolean, password: Boolean): String {
        if (editable || password) return "sensitive-node"
        val safeText = sanitizeLabel(text)
        val safeDescription = sanitizeLabel(description)
        return listOf(safeText, safeDescription, className.take(100), viewId.take(160), clickable.toString())
            .joinToString("|")
    }

    fun isValidScreenName(value: String): Boolean = value.trim().isNotEmpty() && value.trim().length <= 80
    fun isValidTransitionLabel(value: String): Boolean = value.length <= 100 && sanitizeLabel(value).isNotBlank()
}
