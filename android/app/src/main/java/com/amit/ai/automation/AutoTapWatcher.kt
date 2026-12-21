package com.amit.ai.automation

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.graphics.Rect
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.util.Log
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.CopyOnWriteArrayList

/**
 * "Keep an eye on this app and tap that button the moment it shows up."
 *
 * The typical use is skipping YouTube ads: the model starts the song once, then
 * registers a rule here and is done. From then on no model is involved at all —
 * when the accessibility service reports a change in the watched app, a worker
 * thread looks for a visible control whose label is on the rule's list ("Skip
 * ads", "Skip", ...) and clicks it. That is instant, free, and works with the
 * screen off the model's radar.
 *
 * Safety, in the spirit of AutomationPolicy:
 *  - the accessibility callback only schedules a scan; the tap happens on the
 *    worker thread, never inside the event callback;
 *  - labels that AutomationPolicy calls risky (send, pay, delete...) are refused
 *    when the rule is created and are never tapped;
 *  - permission / installer surfaces and password fields are never touched;
 *  - every rule expires (default 30 min) and has a tap limit.
 */
object AutoTapWatcher {

    private class Rule(
        val pkg: String?,
        val labels: List<String>,
        val expiresAt: Long,
        val maxTaps: Int,
    ) {
        @Volatile var taps = 0
        @Volatile var lastTapAt = 0L
        /** BACK-and-retry rounds spent after taps that hit the ad itself (MisTapPolicy.MAX_RETRIES). */
        @Volatile var misTapRetries = 0
    }

    /** Why the watchdog last gave up and handed over to the user, for status / the model. */
    @Volatile private var lastEscalation: String? = null

    private val rules = CopyOnWriteArrayList<Rule>()
    private val thread = HandlerThread("AmitAutoTap").apply { start() }
    private val handler = Handler(thread.looper)

    @Volatile private var scanQueued = false
    @Volatile private var lastScanAt = 0L

    const val MAX_LABELS = 10
    const val MAX_LABEL_LENGTH = 40
    const val MAX_DURATION_MS = 60L * 60L * 1000L
    const val DEFAULT_DURATION_MS = 30L * 60L * 1000L

    /** What "skip ads" means when the model gives no labels of its own. */
    val SKIP_AD_LABELS = listOf(
        "skip ads", "skip ad", "skip this ad", "skip",
        "स्किप", "स्किप करें", "विज्ञापन छोड़ें", "विज्ञापन स्किप करें", "छोड़ें",
    )

    /** Returns an error message when the labels are not acceptable, else null. */
    fun validate(labels: List<String>): String? {
        if (labels.isEmpty()) return "Give at least one button label to watch for."
        if (labels.size > MAX_LABELS) return "Too many labels (limit $MAX_LABELS)."
        for (l in labels) {
            if (l.length > MAX_LABEL_LENGTH) return "“${l.take(20)}…” is too long to be a button label."
            val risky = AutomationPolicy.riskyKeyword(l)
            if (risky != null) {
                return "“$l” is a risky action (matched “$risky”). Auto-tapping is only for harmless buttons like Skip."
            }
        }
        return null
    }

    fun start(pkg: String?, labels: List<String>, durationMs: Long, maxTaps: Int): JSONObject {
        // One rule per package: a new request replaces the old one.
        rules.removeIf { it.pkg == pkg }
        val duration = durationMs.coerceIn(60_000L, MAX_DURATION_MS)
        val rule = Rule(
            pkg = pkg,
            labels = labels.map { AccessibilityNodeHelper.norm(it) }.filter { it.isNotEmpty() },
            expiresAt = SystemClock.elapsedRealtime() + duration,
            maxTaps = maxTaps.coerceIn(1, 200),
        )
        rules.add(rule)
        return statusJson()
    }

    fun stop(): Int {
        val n = rules.size
        rules.clear()
        return n
    }

    fun clear() {
        rules.clear()
    }

    fun statusJson(): JSONObject {
        prune()
        val arr = JSONArray()
        val now = SystemClock.elapsedRealtime()
        for (r in rules) {
            arr.put(
                JSONObject()
                    .put("package", r.pkg ?: JSONObject.NULL)
                    .put("labels", JSONArray(r.labels))
                    .put("taps", r.taps)
                    .put("max_taps", r.maxTaps)
                    .put("minutes_left", ((r.expiresAt - now).coerceAtLeast(0L) / 60_000L)),
            )
        }
        return JSONObject().put("active", rules.size).put("rules", arr)
            .put("last_escalation", lastEscalation ?: JSONObject.NULL)
    }

    private fun prune() {
        val now = SystemClock.elapsedRealtime()
        rules.removeIf { it.expiresAt <= now || it.taps >= it.maxTaps }
    }

    /** Called from the accessibility callback: only schedules a scan, never acts. */
    fun onEvent(service: AmitAccessibilityService, pkg: String) {
        if (rules.isEmpty()) return
        prune()
        if (rules.none { it.pkg == null || it.pkg == pkg }) return
        if (scanQueued) return
        scanQueued = true
        val sinceLast = SystemClock.elapsedRealtime() - lastScanAt
        val delay = (350L - sinceLast).coerceIn(100L, 350L)
        handler.postDelayed({
            scanQueued = false
            lastScanAt = SystemClock.elapsedRealtime()
            runCatching { scan(service) }
        }, delay)
    }

    private fun matches(rawLabel: String, labels: List<String>): Boolean {
        val n = AccessibilityNodeHelper.norm(rawLabel).trimEnd('›', '»', '>', '.', ' ')
        if (n.isEmpty() || n.length > 60) return false
        return labels.any { l -> n == l || (l.contains(' ') && n.startsWith(l)) }
    }

    @Suppress("DEPRECATION")
    private fun scan(service: AmitAccessibilityService) {
        val root = service.activeRoot() ?: return
        val owned = ArrayList<AccessibilityNodeInfo>(64)
        owned.add(root)
        try {
            val rootPkg = root.packageName?.toString() ?: return
            if (AutomationPolicy.isForbiddenPackage(rootPkg)) return
            val rule = rules.firstOrNull { it.pkg == null || it.pkg == rootPkg } ?: return
            val now = SystemClock.elapsedRealtime()
            if (now - rule.lastTapAt < 1500L) return

            val queue = ArrayDeque<AccessibilityNodeInfo>()
            queue.add(root)
            var visited = 0
            while (queue.isNotEmpty() && visited < 500) {
                val node = queue.removeFirst()
                visited++
                if (node.isVisibleToUser && !node.isPassword) {
                    val label = node.text?.toString().orEmpty()
                    val desc = node.contentDescription?.toString().orEmpty()
                    val hit = (label.isNotBlank() && matches(label, rule.labels)) ||
                        (desc.isNotBlank() && matches(desc, rule.labels))
                    if (hit) {
                        val shownLabel = label.ifBlank { desc }
                        // Snapshot only plain values before the accessibility nodes are
                        // recycled. The later verifier never keeps a live NodeInfo.
                        // Take a pre-action fingerprint only when a matching target
                        // is actually found. This keeps the normal watcher path unchanged.
                        val beforeTree = AccessibilityNodeHelper.read(service) ?: return
                        if (beforeTree.packageName != rootPkg) return
                        // This watcher is specifically for ad skipping. A bare Skip
                        // button can mean Skip intro/onboarding, so require ad context.
                        if (!VerifiedVisualMemory.hasAdContextMarkers(beforeTree.nodes)) return
                        val targetSnapshot = tapTargetSnapshot(node, owned)
                        // Never tap anything the policy calls risky, whatever the rule says.
                        if (AutomationPolicy.riskyKeyword(shownLabel) == null &&
                            tap(service, node, owned)
                        ) {
                            rule.taps++
                            rule.lastTapAt = SystemClock.elapsedRealtime()
                            AutomationState.contentVersion++
                            // Verification runs off the accessibility callback. It learns
                            // only when the same app's UI fingerprint changes and ad UI is gone.
                            handler.postDelayed({
                                verifyAndLearn(
                                    service, rootPkg, shownLabel, targetSnapshot,
                                    beforeTree.digest,
                                    VerifiedVisualMemory.hasAdContextMarkers(beforeTree.nodes),
                                    rule,
                                )
                            }, 700L)
                            return
                        }
                    }
                }
                for (i in 0 until node.childCount) {
                    val child = node.getChild(i) ?: continue
                    owned.add(child)
                    queue.add(child)
                }
            }
        } finally {
            for (n in owned) runCatching { n.recycle() }
        }
    }

    @Suppress("DEPRECATION")
    private fun tapTargetSnapshot(
        node: AccessibilityNodeInfo,
        owned: MutableList<AccessibilityNodeInfo>,
    ): JSONObject {
        var target: AccessibilityNodeInfo? = node
        var hops = 0
        while (target != null && !target.isClickable && hops < 4) {
            target = target.parent
            if (target != null) owned.add(target)
            hops++
        }
        // Only a real enabled clickable node may be used as a learned target.
        // The fallback gesture can still execute, but its non-clickable label
        // bounds must never be promoted into verified tap memory.
        val chosen = target?.takeIf { it.isClickable && it.isEnabled } ?: node
        return AccessibilityNodeHelper.describe(chosen)
    }

    /** Only a same-app screen transition with the exact target gone is learnable. */
    private fun verifyAndLearn(
        service: AmitAccessibilityService,
        packageName: String,
        label: String,
        target: JSONObject,
        beforeDigest: String,
        adMarkersBefore: Boolean,
        rule: Rule,
    ) {
        runCatching {
            val after = AccessibilityNodeHelper.read(service) ?: return
            // Mis-tap watchdog: the tap may have hit the ad itself (left the app / ad landing page).
            val sameApp = after.packageName == packageName
            val verdict = MisTapPolicy.classify(
                packageBefore = packageName,
                packageAfter = after.packageName,
                labelsAfter = after.nodes.map { it.label },
                targetStillVisible = sameApp && after.nodes.any {
                    AccessibilityNodeHelper.norm(it.label) == AccessibilityNodeHelper.norm(label)
                },
                adUiAfter = VerifiedVisualMemory.hasAdUiMarkers(after.nodes),
                digestChanged = after.digest != beforeDigest,
            )
            if (verdict == MisTapPolicy.Verdict.LEFT_APP || verdict == MisTapPolicy.Verdict.AD_LANDING) {
                handleMisTap(service, rule, packageName, label, verdict, after.nodes.map { it.label })
                return
            }
            if (!sameApp) return
            if (verdict == MisTapPolicy.Verdict.OK) rule.misTapRetries = 0
            val stillVisible = after.nodes.any {
                AccessibilityNodeHelper.norm(it.label) == AccessibilityNodeHelper.norm(label)
            }
            if (stillVisible) {
                VerifiedVisualMemory.recordFailedTap(
                    service,
                    packageName,
                    label,
                    "auto_tap_target_still_visible_after_dispatch",
                )
                return
            }
            // Skip-ad learning is intentionally conservative: the same app must
            // remain foregrounded, the exact control must disappear, and ad UI
            // markers must also be gone. Otherwise this action is not learnable.
            val shouldLearn = VerifiedLearningPolicy.shouldLearnSkipAd(
                label = label,
                packageBefore = packageName,
                packageAfter = after.packageName,
                digestBefore = beforeDigest,
                digestAfter = after.digest,
                targetGone = true,
                adMarkersBefore = adMarkersBefore,
                adMarkersAfter = VerifiedVisualMemory.hasAdUiMarkers(after.nodes),
            )
            if (!shouldLearn) {
                // The target vanished but the expected ad-state transition was
                // not proven. Quarantine this observation from learning; do not
                // let it silently become a successful memory sample.
                VerifiedVisualMemory.recordFailedTap(
                    service,
                    packageName,
                    label,
                    if (!adMarkersBefore) "pre_action_ad_state_not_confirmed"
                    else "post_action_ad_ui_still_present_or_transition_unverified",
                )
                return
            }
            val metrics = service.resources.displayMetrics
            VerifiedVisualMemory.recordVerifiedTap(
                service,
                packageName,
                label,
                target,
                metrics.widthPixels,
                metrics.heightPixels,
                "skip_ad_same_app_transition_verified",
            )
        }
    }

    /**
     * The tap landed on the ad (the app was left, or an ad landing page opened). Press BACK and let the next
     * scan retry, at most MisTapPolicy.MAX_RETRIES times; then stop this rule and tell the user.
     */
    private fun handleMisTap(
        service: AmitAccessibilityService,
        rule: Rule,
        packageName: String,
        label: String,
        verdict: MisTapPolicy.Verdict,
        labelsAfter: List<String>,
    ) {
        VerifiedVisualMemory.recordFailedTap(service, packageName, label, "mis_tap_${verdict.name.lowercase()}")
        when (MisTapPolicy.plan(verdict, rule.misTapRetries, labelsAfter)) {
            MisTapPolicy.Plan.BACK_AND_RETRY -> {
                rule.misTapRetries++
                val ok = service.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
                Log.i("JarvisSovereign", "MisTap | pkg=$packageName verdict=$verdict action=back ok=$ok retry=${rule.misTapRetries}/${MisTapPolicy.MAX_RETRIES}")
            }
            MisTapPolicy.Plan.ESCALATE -> {
                rules.remove(rule)
                val msg = "Auto-tap in $packageName hit an ad ($verdict) ${rule.misTapRetries} times; I stopped. Please skip it yourself."
                lastEscalation = msg
                Log.w("JarvisSovereign", "MisTap | pkg=$packageName verdict=$verdict action=escalate")
                runCatching { AutomationEvents.error("mistap_escalated", msg) }
            }
            MisTapPolicy.Plan.NONE -> Unit
        }
    }

    @Suppress("DEPRECATION")
    private fun tap(
        service: AmitAccessibilityService,
        node: AccessibilityNodeInfo,
        owned: MutableList<AccessibilityNodeInfo>,
    ): Boolean {
        if (!node.isVisibleToUser || !node.isEnabled || node.isPassword) return false
        // The label is often on a text view inside the real button.
        var target: AccessibilityNodeInfo? = node
        var hops = 0
        while (target != null && !target.isClickable && hops < 4) {
            target = target.parent
            if (target != null) owned.add(target)
            hops++
        }
        if (target != null && target.isClickable) {
            // A disabled clickable parent must never fall through to a raw gesture.
            return target.isEnabled && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        }
        // Fallback: a real touch at the centre of an enabled, visible label only.
        val r = Rect().also { node.getBoundsInScreen(it) }
        if (r.isEmpty) return false
        val path = Path().apply { moveTo(r.exactCenterX(), r.exactCenterY()) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 60))
            .build()
        return service.dispatchGesture(gesture, null, null)
    }
}
