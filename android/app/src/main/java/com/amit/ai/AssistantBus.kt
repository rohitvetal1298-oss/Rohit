package com.amit.ai

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap

/**
 * Tiny event bus so a Service (wake word, bubble) can reach JS without
 * holding a reference to the module instance. The module registers its
 * ReactContext here; everything else just calls emit().
 */
object AssistantBus {
    /** A link worth a mission: http(s):// or a bare www. address (the JS side turns www. into https://). */
    val LINK_RE = Regex("https?://|\\bwww\\.", RegexOption.IGNORE_CASE)

    @Volatile
    var reactContext: ReactApplicationContext? = null

    /**
     * "Hey Jarvis" was heard and the activity was asked to open. JS pulls this
     * (consumeLaunchVoice) instead of depending only on an event, because the
     * event is lost whenever React is not mounted yet or the activity is still
     * being created - which is why Voice mode sometimes never opened.
     */
    @Volatile
    private var pendingWakeAt = 0L

    fun markWake() {
        pendingWakeAt = System.currentTimeMillis()
    }

    fun peekPendingWake(): Boolean {
        val at = pendingWakeAt
        return at != 0L && System.currentTimeMillis() - at < 20_000L
    }

    /** True once per wake, for up to 20 s after it. */
    fun takePendingWake(): Boolean {
        val at = pendingWakeAt
        pendingWakeAt = 0L
        return at != 0L && System.currentTimeMillis() - at < 20_000L
    }

    fun emit(name: String) = emit(name, null, null)

    fun emit(name: String, key: String?, value: String?) {
        val ctx = reactContext ?: return
        val map: WritableMap = Arguments.createMap()
        if (key != null) map.putString(key, value)
        map.putDouble("ts", System.currentTimeMillis().toDouble())
        try {
            ctx.emitDeviceEvent(name, map)
        } catch (_: Throwable) {
        }
    }

    /**
     * Sovereign mission intake: pushes a structured "please run a mission" event to JS (source = share |
     * notification | telegram). JS decides (opt-in flags) whether to queue it; nothing runs natively.
     */
    fun emitMission(source: String, text: String, pkg: String? = null) {
        try {
            val json = org.json.JSONObject().put("source", source).put("text", text.take(2000))
            if (pkg != null) json.put("pkg", pkg)
            emit("AmitMission", "json", json.toString())
        } catch (_: Throwable) {
        }
    }
}
