package com.amit.ai

/** Pure policy for editing Android's colon-separated enabled accessibility component list. */
internal object AmitAccessibilityTogglePolicy {
    data class Change(val services: List<String>, val changed: Boolean)

    fun parse(raw: String?): List<String> = raw
        ?.takeIf { it.isNotBlank() && !it.equals("null", ignoreCase = true) }
        ?.split(':')
        ?.map { it.trim() }
        ?.filter { it.isNotEmpty() }
        ?: emptyList()

    fun enable(raw: String?, ownComponent: String): Change {
        val current = parse(raw)
        if (current.any { sameComponent(it, ownComponent) }) return Change(current, false)
        return Change(current + ownComponent, true)
    }

    fun disable(raw: String?, ownComponent: String): Change {
        val current = parse(raw)
        val updated = current.filterNot { sameComponent(it, ownComponent) }
        return Change(updated, updated.size != current.size)
    }

    fun contains(rawServices: List<String>, ownComponent: String): Boolean =
        rawServices.any { sameComponent(it, ownComponent) }

    private fun sameComponent(candidate: String, own: String): Boolean {
        if (candidate.equals(own, ignoreCase = true)) return true
        val candidateClass = candidate.substringAfter('/', "").let { if (it.startsWith('.')) candidate.substringBefore('/') + it else it }
        val ownClass = own.substringAfter('/', "").let { if (it.startsWith('.')) own.substringBefore('/') + it else it }
        return candidate.substringBefore('/').equals(own.substringBefore('/'), ignoreCase = true) &&
            candidateClass.equals(ownClass, ignoreCase = true)
    }
}
