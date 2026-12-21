package com.amit.ai.webagent

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.app.DownloadManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.net.Uri
import android.os.Environment
import android.os.Handler
import android.os.Message
import android.os.Looper
import android.util.Log
import android.view.View
import android.webkit.CookieManager
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject
import java.io.File
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The "hands": one reusable, offscreen WebView (never attached to a window) driven from the main thread.
 * Not thread-safe by design: the orchestrator calls it one step at a time.
 * Always call [destroy] when the task is over.
 */
class HeadlessWebEngine(context: Context, private val index: DownloadIndex? = null, private val loadImages: Boolean = false, private val onEvent: (String) -> Unit = {}) : WebHands {
    private val appContext = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    /** The phone's real WebView User-Agent (minus the "; wv" / "Version/x" markers); [USER_AGENT] only if the device gives none. */
    private val uaString: String by lazy {
        UserAgentPolicy.clean(try { WebSettings.getDefaultUserAgent(appContext) } catch (_: Throwable) { null }, USER_AGENT)
    }

    private var webView: WebView? = null
    private var settleWaiter: CancellableContinuation<Unit>? = null
    private var navCount = 0
    private var lastMainFrameError: String? = null
    private var pendingDownload: Deferred<DownloadOutcome>? = null
    private val popupPolicy = PopupPolicy()
    private var handoffSession: HumanHandoff.Session? = null

    /** Key words of the task's goal: links and fields that contain them are listed first in every page snapshot. Set before the task starts. */
    @Volatile var goalWords: List<String> = emptyList()

    /** Logs to logcat and copies the line into the mission log. */
    private fun jlog(line: String) { Log.i(TAG, line); try { onEvent(line) } catch (_: Throwable) {} }

    /** URLs visited in order (redirects included), capped at [MAX_REDIRECTS]. */
    val redirectChain: List<String> get() = chain.toList()
    private val chain = ArrayDeque<String>()

    // ---------------------------------------------------------------- public API

    /** Loads [url], waits for load + 1500 ms of quiet (max [STEP_TIMEOUT_MS]), then distills the DOM. */
    override suspend fun loadUrl(url: String): DistilledPageState {
        ensureWebView()
        lastMainFrameError = null
        onMain { webView!!.loadUrl(url) }
        awaitSettled(STEP_TIMEOUT_MS)
        return distillCurrentPage()
    }

    /** Clicks the element tagged `data-jarvis-id=[id]`; waits for any navigation it causes, then distills. */
    override suspend fun clickElementById(id: Int): DistilledPageState {
        ensureWebView()
        val before = navCount
        val r = WebAgentUrls.unwrapJsString(evalJs(DomDistiller.clickScript(id)))
        if (r == "NOT_FOUND") Log.w(TAG, "click: element $id not found in DOM")
        delay(NAV_DETECT_MS)
        if (navCount != before) awaitSettled(STEP_TIMEOUT_MS) else delay(DEBOUNCE_MS)
        return distillCurrentPage()
    }

    /** TYPE: types into a search box / form field (never a password) and optionally submits; waits for any navigation. */
    override suspend fun typeIntoElement(id: Int, text: String, submit: Boolean): StepResult {
        ensureWebView()
        val before = navCount
        val r = WebAgentUrls.unwrapJsString(evalJs(DomDistiller.typeScript(id, text.take(WebAgentPrompt.MAX_TYPE_CHARS), submit))) ?: "NO_ANSWER"
        jlog("[JarvisWebAgent] Type | element $id <- ${text.length} chars, submit=$submit -> $r")
        delay(NAV_DETECT_MS)
        if (submit && navCount != before) awaitSettled(STEP_TIMEOUT_MS) else delay(if (submit) DEBOUNCE_MS else 400L)
        return StepResult(distillCurrentPage(), r)
    }

    /** SCROLL: one screen down (lazy-loaded content gets a moment to appear). */
    override suspend fun scrollDown(): StepResult {
        ensureWebView()
        val r = WebAgentUrls.unwrapJsString(evalJs(DomDistiller.SCROLL_SCRIPT)) ?: "NO_ANSWER"
        delay(700)
        return StepResult(distillCurrentPage(), r)
    }

    /** BACK: one step back in the WebView history, then waits for the page. */
    override suspend fun goBack(): StepResult {
        ensureWebView()
        val before = navCount
        val can = onMain { val w = webView; if (w != null && w.canGoBack()) { w.goBack(); true } else false }
        if (!can) return StepResult(distillCurrentPage(), "NO_HISTORY")
        delay(NAV_DETECT_MS)
        if (navCount != before) awaitSettled(STEP_TIMEOUT_MS) else delay(DEBOUNCE_MS)
        return StepResult(distillCurrentPage(), "OK")
    }

    /** Waits [seconds] (client-side timers keep running in the live WebView) and re-distills. */
    override suspend fun waitAndDistill(seconds: Int): DistilledPageState {
        delay(seconds.coerceIn(1, MAX_WAIT_SECONDS) * 1000L)
        return distillCurrentPage()
    }

    override suspend fun distillCurrentPage(): DistilledPageState {
        ensureWebView()
        val raw = WebAgentUrls.unwrapJsString(evalJs(DomDistiller.distillScript(goalWords)))
        var parsed = try { raw?.let { DistilledPageState.fromJson(JSONObject(it)) } } catch (e: Exception) { null }
        // After a renderer crash the fresh view is blank; tell the Brain why instead of showing it an empty page.
        val err = lastMainFrameError
        if (parsed != null && err != null && (parsed.url.isBlank() || parsed.url == "about:blank"))
            parsed = parsed.copy(visibleTextSummary = "PAGE_ERROR: $err")
        return parsed ?: DistilledPageState(
            url = onMain { webView?.url }.orEmpty(), title = "",
            visibleTextSummary = lastMainFrameError?.let { "PAGE_ERROR: $it" } ?: "DISTILL_ERROR: no result",
            interactiveElements = emptyList(), mediaLinks = emptyList(),
            activeTimersDetected = false, possibleCaptcha = false)
    }

    /** Everything visible on the page as plain text (capped at [MAX_FULL_TEXT] chars), for complete answers. */
    override suspend fun fullVisibleText(): String? {
        ensureWebView()
        val raw = WebAgentUrls.unwrapJsString(evalJs(
            "(function(){try{return ((document.body&&document.body.innerText)||'').replace(/[ \\t]+/g,' ').replace(/\\n{3,}/g,'\\n\\n').trim().substring(0,$MAX_FULL_TEXT);}catch(e){return '';}})()"))
        return raw?.takeIf { it.isNotBlank() }
    }

    /**
     * Human handoff: the SAME live WebView (cookies + DOM + task state) is moved into the translucent overlay Activity.
     * Suspends until the user taps Done / Resume, cancels, or [HandoffPolicy.TIMEOUT_MS] passes; the view is moved back
     * to headless (images off again) before this returns.
     */
    override suspend fun requestHandoff(reason: String, url: String): HandoffOutcome {
        val w = webView ?: return HandoffOutcome.UNSUPPORTED
        val done = CompletableDeferred<HandoffOutcome>()
        val session = HumanHandoff.Session(w, reason, url, done,
            onAttach = { v -> v.settings.loadsImagesAutomatically = true; v.settings.blockNetworkImage = false },   // a captcha needs its pictures
            onDetach = { v ->
                v.settings.loadsImagesAutomatically = loadImages
                (v.context as? android.content.MutableContextWrapper)?.baseContext = appContext
                v.measure(View.MeasureSpec.makeMeasureSpec(VIEW_W, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(VIEW_H, View.MeasureSpec.EXACTLY))
                v.layout(0, 0, VIEW_W, VIEW_H)
                v.onResume(); v.resumeTimers()
            })
        handoffSession = session
        try {
            onMain { HumanHandoff.open(appContext, session) }
            val outcome = withTimeoutOrNull(HandoffPolicy.TIMEOUT_MS) { done.await() } ?: HandoffOutcome.TIMED_OUT
            onMain { HumanHandoff.close(appContext, session) }
            jlog("[JarvisWebAgent] Handoff | ended: $outcome")
            return outcome
        } finally {
            handoffSession = null
            main.post { HumanHandoff.close(appContext, session) }       // also on cancel / Stop: never leave the view in the overlay
        }
    }

    /**
     * Phase 4 last resort: validates again, wraps and runs one helper script with a [JsSandbox.TIMEOUT_MS] timeout.
     * The script only locates; an element it found is tagged here so the loop can click it like any other element.
     */
    override suspend fun runSandboxedHelper(script: String): JsFinding {
        JsSandbox.validate(script)?.let { jlog("[JarvisWebAgent] Sandbox | engine refused the script: $it"); return JsFinding.None(it) }
        ensureWebView()
        val raw = evalJs(JsSandbox.wrap(script), JsSandbox.TIMEOUT_MS)
        if (raw == null) { jlog("[JarvisWebAgent] Sandbox | helper script gave no answer within ${JsSandbox.TIMEOUT_MS / 1000}s"); return JsFinding.None("timed out") }
        val finding = JsSandbox.parseFinding(WebAgentUrls.unwrapJsString(raw))
        if (finding is JsFinding.Element) {
            val tagged = WebAgentUrls.unwrapJsString(evalJs(DomDistiller.tagScript(finding.selector, JsSandbox.TAG_ID)))
            if (tagged != "OK") return JsFinding.None("selector '${finding.selector.take(60)}' matched nothing ($tagged)")
        }
        return finding
    }

    /**
     * Saved logins: types the saved username / password into the visible sign-in form and submits it. The engine re-checks that the
     * page is https and on EXACTLY the saved host, and the script refuses a form whose action points to another website, so a look-alike
     * page can never receive the password. The credentials exist only inside the script string handed to the page; they are never logged.
     */
    override suspend fun fillLogin(credentials: LoginCredentials): LoginOutcome {
        ensureWebView()
        val url = currentUrl().orEmpty()
        if (!LoginPolicy.canUse(credentials.host, url)) { jlog("[JarvisWebAgent] Login | refused: page is not https on ${credentials.host}"); return LoginOutcome.UNSAFE_FORM }
        val ready = LoginScript.parseFill(WebAgentUrls.unwrapJsString(evalJs(LoginScript.fillScript(credentials.username, credentials.password()))))
            ?: return LoginOutcome.NO_FORM
        if (ready == LoginOutcome.UNSAFE_FORM || ready == LoginOutcome.NO_FORM) return ready
        delay(LOGIN_SUBMIT_DELAY_MS)                          // let the page's own scripts see the typed values (enables the button)
        val before = navCount
        val r = WebAgentUrls.unwrapJsString(evalJs(LoginScript.SUBMIT_SCRIPT))
        jlog("[JarvisWebAgent] Login | form filled on ${credentials.host}, submit via ${r ?: "no answer"}")
        delay(NAV_DETECT_MS)
        if (navCount != before) awaitSettled(STEP_TIMEOUT_MS) else delay(LOGIN_AJAX_WAIT_MS)   // login via fetch() changes the DOM without a navigation
        return ready
    }

    /**
     * Visual Eye: switches images on for a moment, draws the live view into ONE <= 720 px wide RGB_565 bitmap, JPEG-encodes it
     * and recycles the bitmap at once. Returns null for a blank frame (an unattached WebView can draw nothing on some devices).
     */
    override suspend fun captureVisualFrame(): VisualFrame? {
        ensureWebView()
        onMain { webView?.settings?.let { it.loadsImagesAutomatically = true; it.blockNetworkImage = false } }
        delay(VisualEye.SETTLE_MS)                                   // let the pictures / canvas paint
        val frame = onMain { renderFrame() }
        onMain { webView?.settings?.loadsImagesAutomatically = loadImages }
        return frame
    }

    private fun renderFrame(): VisualFrame? {
        val w = webView ?: return null
        val bw = VisualEye.MAX_WIDTH
        val bh = bw * VIEW_H / VIEW_W
        var bmp: Bitmap? = null
        try {
            bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.RGB_565)
            val c = Canvas(bmp)
            c.scale(bw.toFloat() / VIEW_W, bh.toFloat() / VIEW_H)
            w.draw(c)
            val first = bmp.getPixel(0, 0)
            var varied = false
            var y = 0
            while (y < bh && !varied) { var x = 0; while (x < bw) { if (bmp.getPixel(x, y) != first) { varied = true; break }; x += 24 }; y += 24 }
            if (!varied) { jlog("[JarvisWebAgent] VisualEye | blank frame, nothing drawn"); return null }
            val out = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, VisualEye.JPEG_QUALITY, out)
            return VisualFrame(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), bw, bh)
        } catch (e: Throwable) {
            jlog("[JarvisWebAgent] VisualEye | screenshot failed: ${e.javaClass.simpleName}")
            return null
        } finally {
            bmp?.recycle()                                            // always: 4 GB RAM
        }
    }

    /** Visual Eye: clicks at a fraction of the viewport (engine-owned script), waits for any navigation, distills again. */
    override suspend fun tapAtFraction(fx: Double, fy: Double): DistilledPageState {
        ensureWebView()
        val before = navCount
        val r = WebAgentUrls.unwrapJsString(evalJs(VisualEye.tapScript(fx, fy)))
        jlog("[JarvisWebAgent] VisualEye | tap result: ${r ?: "no answer"}")
        delay(NAV_DETECT_MS)
        if (navCount != before) awaitSettled(STEP_TIMEOUT_MS) else delay(DEBOUNCE_MS)
        return distillCurrentPage()
    }

    /** The URL currently shown (after redirects), or null. */
    suspend fun currentUrl(): String? = onMain { webView?.url }

    /**
     * Returns the file download the page triggered since the last call (waiting for it to finish), or null.
     * Check this after every load/click: a click on "Download" often ends in a file, not a new page.
     */
    override suspend fun takeDownload(): DownloadOutcome? {
        val d = pendingDownload ?: return null
        pendingDownload = null
        return d.await()
    }

    /** Downloads [url] with the WebView's cookies and user agent (for the DOWNLOAD_URL action). */
    override suspend fun downloadUrl(url: String): DownloadOutcome {
        ensureWebView()
        val referer = currentUrl()
        return startDownload(url, uaString, null, null, referer).also { Log.i(TAG, "download ${it.path} ok=${it.completed}") }
    }

    /**
     * Downloads an APK the user has ALREADY confirmed (name, size and URL were shown first). Uses the same cookies and
     * User-Agent as the page session; needs no WebView. The file is only saved, never installed.
     */
    suspend fun downloadApproved(url: String, referer: String?): DownloadOutcome =
        startDownload(url, uaString, null, null, referer, approvedApk = true)
            .also { jlog("[JarvisWebAgent] approved APK download ${it.path} ok=${it.completed}") }

    /** Set by the agent before destroy(): wipe cookies / storage / cache with the session (default = yes). */
    @Volatile var wipeSessionOnDestroy: Boolean = true

    override fun destroy() {
        scope.cancel()
        val finish = Runnable {
            main.removeCallbacksAndMessages(null)
            // Module 7.6: wipe BEFORE the view is destroyed (clearCache needs a live view).
            if (wipeSessionOnDestroy) EphemeralSession.wipe(webView) { jlog(it) }
            settleWaiter?.let { if (it.isActive) it.cancel() }
            settleWaiter = null
            handoffSession?.let { HumanHandoff.close(appContext, it); handoffSession = null }
            webView?.let { w ->
                try {
                    w.stopLoading()
                    w.loadUrl("about:blank")
                    w.clearHistory()
                    w.setDownloadListener(null)
                    w.webViewClient = WebViewClient()
                    w.webChromeClient = null
                    (w.parent as? android.view.ViewGroup)?.removeView(w)
                    w.removeAllViews()
                    w.onPause()
                    w.destroy()
                } catch (e: Throwable) { Log.w(TAG, "destroy: ${e.message}") }
            }
            webView = null
            pendingDownload = null
        }
        if (Looper.myLooper() == Looper.getMainLooper()) finish.run() else main.post(finish)
    }

    // ---------------------------------------------------------------- setup

    @SuppressLint("SetJavaScriptEnabled")
    private suspend fun ensureWebView() {
        if (webView != null) return
        onMain {
            if (webView != null) return@onMain
            val w = WebView(android.content.MutableContextWrapper(appContext))   // lets the SAME view move into the handoff overlay
            w.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                loadsImagesAutomatically = loadImages   // off (saves RAM + bandwidth) unless targetType == IMAGE; Visual Eye switches it on briefly
                userAgentString = uaString
                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                javaScriptCanOpenWindowsAutomatically = true    // popups reach onCreateWindow, where the PopupPolicy decides
                setSupportMultipleWindows(true)
                allowFileAccess = false
                allowContentAccess = false
                mediaPlaybackRequiresUserGesture = true
            }
            CookieManager.getInstance().apply { setAcceptCookie(true); setAcceptThirdPartyCookies(w, true) }
            w.webViewClient = client
            w.webChromeClient = chrome
            w.setDownloadListener { url, ua, cd, mime, _ -> onDownloadRequested(url, ua, cd, mime) }
            // Never attached to a window, so give it a real size or every element measures 0x0 and looks hidden.
            w.measure(View.MeasureSpec.makeMeasureSpec(VIEW_W, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(VIEW_H, View.MeasureSpec.EXACTLY))
            w.layout(0, 0, VIEW_W, VIEW_H)
            w.onResume()                                  // keeps page timers (countdowns) running
            w.resumeTimers()                              // an unattached view is treated as hidden; do not let Chromium throttle it
            webView = w
        }
    }

    // ---------------------------------------------------------------- WebView callbacks (main thread)

    private val settleRunnable = Runnable {
        settleWaiter?.let { if (it.isActive) it.resume(Unit) }
        settleWaiter = null
    }

    private val client = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            val scheme = request.url.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") {   // intent:, market:, tel: … must not launch apps
                Log.i(TAG, "blocked non-web scheme: $url")
                return true
            }
            if (request.isForMainFrame && PopupPolicy.isRedirectLoop(url, chain.toList())) {
                jlog("[JarvisWebAgent] Popup/redirect drop | redirect loop, $url already visited 3 times")
                return true
            }
            record(url)
            if (request.isForMainFrame && WebAgentUrls.isFileUrl(url)) {
                Log.i(TAG, "file URL trapped: $url")
                onDownloadRequested(url, uaString, null, null)
                return true
            }
            return false
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
            navCount++
            main.removeCallbacks(settleRunnable)           // a new navigation restarts the quiet period
            record(url)
        }

        override fun onPageFinished(view: WebView, url: String) {
            record(url)
            main.removeCallbacks(settleRunnable)
            main.postDelayed(settleRunnable, DEBOUNCE_MS)  // let JS/AJAX frameworks settle
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                lastMainFrameError = "${error.errorCode} ${error.description}"
                Log.w(TAG, "main frame error: $lastMainFrameError for ${request.url}")
                main.removeCallbacks(settleRunnable)
                main.postDelayed(settleRunnable, 200)
            }
        }

        /** The renderer can be killed on a 4 GB phone. Returning false (the default) would kill the whole app. */
        @TargetApi(26)
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            lastMainFrameError = "browser engine stopped (crashed=${detail.didCrash()}); low memory?"
            Log.w(TAG, lastMainFrameError!!)
            main.removeCallbacks(settleRunnable)
            main.post(settleRunnable)
            try { view.destroy() } catch (_: Throwable) {}
            if (webView === view) webView = null          // ensureWebView() builds a fresh one on the next call
            return true
        }

        override fun onReceivedSslError(view: WebView, handler: android.webkit.SslErrorHandler, error: android.net.http.SslError) {
            handler.cancel()                               // never proceed past a bad certificate
            lastMainFrameError = "SSL error: ${error.primaryError}"
        }
    }

    private val chrome = object : WebChromeClient() {
        /**
         * Popup hijack control. The popup is opened in a tiny throw-away WebView that is destroyed within ~2.5 s and never
         * renders anything: only its first URL is read. A legitimate target="_blank" / window.open URL is then loaded in the
         * ACTIVE WebView (same cookies, same task); empty, repeating or flooding popups are dropped silently.
         */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val temp = WebView(appContext)
            temp.settings.javaScriptEnabled = false
            temp.settings.loadsImagesAutomatically = false
            var done = false
            val timeoutHolder = arrayOfNulls<Runnable>(1)
            fun finish(url: String?) {
                if (done) return
                done = true
                timeoutHolder[0]?.let { main.removeCallbacks(it) }
                settlePopup(temp, url, view)
            }
            temp.webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    val u = request.url.toString()
                    if (!u.equals("about:blank", true)) finish(u)
                    return true
                }
                override fun onPageStarted(v: WebView, url: String, favicon: Bitmap?) {
                    if (!url.equals("about:blank", true)) finish(url)
                }
            }
            transport.webView = temp
            resultMsg.sendToTarget()
            val timeout = Runnable { finish(null) }          // nothing real appeared: an empty popup
            timeoutHolder[0] = timeout
            main.postDelayed(timeout, POPUP_WAIT_MS)
            return true
        }

        // A blocking alert()/confirm() would freeze the headless page forever.
        override fun onJsAlert(view: WebView, url: String, message: String, result: JsResult): Boolean { result.confirm(); return true }
        override fun onJsConfirm(view: WebView, url: String, message: String, result: JsResult): Boolean { result.cancel(); return true }
        override fun onJsPrompt(view: WebView, url: String, message: String, defaultValue: String?, result: JsPromptResult): Boolean { result.cancel(); return true }
        override fun onJsBeforeUnload(view: WebView, url: String, message: String, result: JsResult): Boolean { result.confirm(); return true }
    }

    /** Destroys the throw-away popup view and applies the [popupPolicy] decision to its first URL. Main thread. */
    private fun settlePopup(temp: WebView, url: String?, opener: WebView) {
        main.post { try { temp.stopLoading(); temp.destroy() } catch (_: Throwable) {} }     // never destroy a view inside its own callback
        when (val d = popupPolicy.decide(url)) {
            is PopupPolicy.Decision.Swap -> {
                jlog("[JarvisWebAgent] Popup swap | ${d.url} -> active WebView")
                val referer = opener.url
                if (referer.isNullOrEmpty()) opener.loadUrl(d.url) else opener.loadUrl(d.url, mapOf("Referer" to referer))
            }
            is PopupPolicy.Decision.Drop -> jlog("[JarvisWebAgent] Popup drop | ${d.why} | ${url ?: "no url"}")
        }
    }

    private fun record(url: String) {
        if (url.isBlank() || url == "about:blank" || chain.lastOrNull() == url) return
        chain.addLast(url)
        jlog("[JarvisWebAgent] Redirect | $url")
        while (chain.size > MAX_REDIRECTS) chain.removeFirst()
    }

    // ---------------------------------------------------------------- downloads

    private fun onDownloadRequested(url: String, userAgent: String?, contentDisposition: String?, mime: String?) {
        main.removeCallbacks(settleRunnable)
        main.postDelayed(settleRunnable, 300)             // a download never fires onPageFinished; do not wait 20 s
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            pendingDownload = completed(DownloadOutcome(url.take(60), null, false, "blob/data URLs cannot be downloaded in the background"))
            return
        }
        val referer = webView?.url
        pendingDownload = scope.async { startDownload(url, userAgent ?: uaString, contentDisposition, mime, referer) }
    }

    private fun completed(o: DownloadOutcome): Deferred<DownloadOutcome> = scope.async { o }

    private suspend fun startDownload(url: String, ua: String, cd: String?, mime: String?, referer: String?, approvedApk: Boolean = false): DownloadOutcome {
        return try {
            val cookies = CookieManager.getInstance().getCookie(url)
            val cleanName = URLUtil.guessFileName(url, cd, mime).replace(Regex("[^\\p{L}\\p{N} ._-]"), "_")

            // Duplicate check 1: this exact (normalized) URL was already downloaded and verified.
            index?.findByUrl(url)?.let { return duplicateOutcome(url, it, "same URL") }
            // Duplicate check 2 + APK gate: a lightweight HEAD request tells the file name + exact size before downloading anything.
            val head = headInfo(url, ua, cookies, referer)
            val headName = head?.let {
                URLUtil.guessFileName(it.finalUrl, it.contentDisposition ?: cd, it.mime ?: mime).replace(Regex("[^\\p{L}\\p{N} ._-]"), "_")
            }
            if (head != null && headName != null && head.size > 0) {
                index?.findByNameAndSize(headName, head.size)?.let { return duplicateOutcome(url, it, "same file name + size (${head.size} bytes)") }
            }
            // APK: ask the user BEFORE the download starts. Nothing is fetched or saved until they say yes.
            if (!approvedApk && ApkGate.isApk(headName ?: cleanName, head?.mime ?: mime, head?.finalUrl ?: url)) {
                val name = headName ?: cleanName
                jlog("[JarvisWebAgent] APK gate | download NOT started | $name | ${head?.size ?: -1} bytes | $url")
                return DownloadOutcome(url, null, false, null, fileName = name, mime = head?.mime ?: mime,
                    needsApkConfirmation = true, sizeBytes = head?.size ?: -1L)
            }

            val dm = appContext.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val saveName = headName ?: cleanName
            val name = "${System.currentTimeMillis()}_$saveName"
            val req = DownloadManager.Request(Uri.parse(url))
                .addRequestHeader("User-Agent", ua)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalFilesDir(appContext, Environment.DIRECTORY_DOWNLOADS, name)
            if (!cookies.isNullOrEmpty()) req.addRequestHeader("Cookie", cookies)
            if (!referer.isNullOrEmpty()) req.addRequestHeader("Referer", referer)
            if (!mime.isNullOrEmpty()) req.setMimeType(mime)
            val id = dm.enqueue(req)
            val path = File(appContext.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name).absolutePath
            Log.i(TAG, "download enqueued id=$id -> $path")
            awaitDownload(dm, id, path, url, saveName)
        } catch (e: Exception) {
            DownloadOutcome(url, null, false, e.message ?: e.javaClass.simpleName)
        }
    }

    private fun duplicateOutcome(url: String, rec: DownloadRecord, why: String): DownloadOutcome {
        jlog("[JarvisWebAgent] Duplicate skip | $why | already saved at ${rec.path}")
        return DownloadOutcome(url, rec.path, true, null, duplicate = true, fileName = rec.fileName)
    }

    private class HeadInfo(val size: Long, val finalUrl: String, val contentDisposition: String?, val mime: String?)

    /** Lightweight header-only request (same cookies / User-Agent); null when the server refuses HEAD or is slow. */
    private suspend fun headInfo(url: String, ua: String, cookies: String?, referer: String?): HeadInfo? =
        withTimeoutOrNull(HEAD_TIMEOUT_MS) {
            withContext(Dispatchers.IO) {
                try {
                    val b = Request.Builder().url(url).head().header("User-Agent", ua)
                    if (!cookies.isNullOrEmpty()) b.header("Cookie", cookies)
                    if (!referer.isNullOrEmpty()) b.header("Referer", referer)
                    headClient.newCall(b.build()).execute().use { r ->
                        if (!r.isSuccessful) null
                        else HeadInfo(r.header("Content-Length")?.toLongOrNull() ?: -1L, r.request.url.toString(),
                            r.header("Content-Disposition"), r.header("Content-Type")?.substringBefore(';')?.trim())
                    }
                } catch (_: Exception) { null }
            }
        }

    private suspend fun awaitDownload(dm: DownloadManager, id: Long, path: String, url: String, cleanName: String): DownloadOutcome =
        withTimeoutOrNull(DOWNLOAD_TIMEOUT_MS) { pollDownload(dm, id, path, url, cleanName) }
            ?: DownloadOutcome(url, path, false, "still downloading after ${DOWNLOAD_TIMEOUT_MS / 1000}s", fileName = cleanName)

    private suspend fun pollDownload(dm: DownloadManager, id: Long, path: String, url: String, cleanName: String): DownloadOutcome {
        while (true) {
            val outcome = dm.query(DownloadManager.Query().setFilterById(id))?.use { c ->
                if (!c.moveToFirst()) null
                else when (c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
                    DownloadManager.STATUS_SUCCESSFUL -> DownloadOutcome(url, path, true, fileName = cleanName,
                        mime = c.getColumnIndex(DownloadManager.COLUMN_MEDIA_TYPE).takeIf { it >= 0 }?.let { c.getString(it) })
                    DownloadManager.STATUS_FAILED -> DownloadOutcome(
                        url, null, false, "download failed (reason ${c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))})", fileName = cleanName)
                    else -> null
                }
            }
            if (outcome != null) return outcome
            delay(500)
        }
    }

    // ---------------------------------------------------------------- main-thread plumbing

    private suspend fun <T> onMain(block: () -> T): T = suspendCancellableCoroutine { c ->
        val run = Runnable {
            try { c.resume(block()) } catch (e: Throwable) { c.resumeWithException(e) }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) run.run() else main.post(run)
    }

    /** Runs [js] in the page. Returns null if there is no view or the page never answers within [JS_TIMEOUT_MS] (hung/crashed renderer). */
    private suspend fun evalJs(js: String, timeoutMs: Long = JS_TIMEOUT_MS): String? = withTimeoutOrNull(timeoutMs) {
        suspendCancellableCoroutine<String?> { c ->
            main.post {
                try {
                    val w = webView
                    if (w == null) { if (c.isActive) c.resume(null) }
                    else w.evaluateJavascript(js) { r -> if (c.isActive) c.resume(r) }
                } catch (e: Throwable) {
                    if (c.isActive) c.resumeWithException(e)
                }
            }
        }
    }

    /** Suspends until the page has been quiet for [DEBOUNCE_MS], or [timeoutMs] passes (then we distill what is there). */
    private suspend fun awaitSettled(timeoutMs: Long) {
        val finished = withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine<Unit> { c ->
                main.post {
                    settleWaiter?.let { if (it.isActive) it.cancel() }
                    settleWaiter = c
                    c.invokeOnCancellation { main.post { if (settleWaiter === c) settleWaiter = null } }
                }
            }
        }
        if (finished == null) Log.w(TAG, "step timed out after ${timeoutMs}ms; distilling partial page")
    }

    private val headClient: OkHttpClient by lazy {
        OkHttpClient.Builder().callTimeout(8, TimeUnit.SECONDS).connectTimeout(5, TimeUnit.SECONDS).build()
    }

    companion object {
        const val TAG = "JarvisWebAgent"
        const val STEP_TIMEOUT_MS = 20_000L
        const val DEBOUNCE_MS = 1_500L
        private const val NAV_DETECT_MS = 800L
        private const val LOGIN_SUBMIT_DELAY_MS = 400L
        private const val LOGIN_AJAX_WAIT_MS = 2_500L
        private const val JS_TIMEOUT_MS = 10_000L
        private const val DOWNLOAD_TIMEOUT_MS = 180_000L
        private const val HEAD_TIMEOUT_MS = 8_000L
        private const val POPUP_WAIT_MS = 2_500L
        private const val MAX_FULL_TEXT = 30_000
        private const val MAX_WAIT_SECONDS = 25
        private const val MAX_REDIRECTS = 20
        private const val VIEW_W = 1080
        private const val VIEW_H = 2200
        const val USER_AGENT =
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) " +
            "Chrome/124.0.0.0 Mobile Safari/537.36"
    }
}
