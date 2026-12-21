package com.amit.ai.webagent

import org.json.JSONTokener

/** Pure helpers (no Android classes) so they can be unit-tested on the JVM. */
object WebAgentUrls {
    private val FILE_EXT = Regex(".*\\.(pdf|docx?|xlsx?|pptx?|apk|zip|rar|7z)$", RegexOption.IGNORE_CASE)

    /** True when the URL path ends in a downloadable-file extension (query string and fragment ignored). */
    fun isFileUrl(url: String): Boolean = FILE_EXT.matches(url.substringBefore('#').substringBefore('?'))

    /** `evaluateJavascript` hands back a JSON-encoded string literal (or "null"); this returns the inner string. */
    fun unwrapJsString(raw: String?): String? {
        if (raw == null || raw == "null") return null
        return try { JSONTokener(raw).nextValue() as? String } catch (_: Exception) { null }
    }
}

/**
 * JavaScript injected with `webView.evaluateJavascript`. Output is one JSON string, kept under ~6 KB.
 * Every visible, relevant link/button gets a `data-jarvis-id="1..N"` attribute in the live DOM so a later
 * click by id hits exactly the element Gemini saw. NOTE: keep `$` out of these scripts (Kotlin raw string).
 */
object DomDistiller {
    const val MAX_ELEMENTS = 80
    const val MAX_JSON_CHARS = 9000
    const val SUMMARY_CHARS = 3500

    val DISTILL_SCRIPT: String = """
(function () {
  try {
    var MAX_EL = $MAX_ELEMENTS, MAX_JSON = $MAX_JSON_CHARS, SUMMARY = $SUMMARY_CHARS;
    var old = document.querySelectorAll('[data-jarvis-id]');
    for (var i = 0; i < old.length; i++) old[i].removeAttribute('data-jarvis-id');

    var text = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim();
    var GW = window.__jg || [];
    var docH = Math.max(document.documentElement ? document.documentElement.scrollHeight : 0, document.body ? document.body.scrollHeight : 0, 1);
    var sy = window.pageYOffset || 0, vh = window.innerHeight || 1;
    var frac = Math.min(1, sy / Math.max(1, docH - vh));
    var atEnd = sy + vh >= docH - 4;
    var off = docH <= vh * 1.2 ? 0 : Math.max(0, Math.min(text.length - SUMMARY, Math.floor(text.length * frac) - 300));
    var summary = text.substring(off, off + SUMMARY);
    var scrollInfo = Math.round(frac * 100) + '% - ' + (atEnd ? 'end of page' : 'more below');

    function visible(el) {
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      var cs = window.getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
    }
    function fieldLabel(el) {
      var t = el.getAttribute('aria-label') || el.placeholder || el.title || '';
      if (!t && el.id) { var lb = document.querySelector('label[for="' + el.id + '"]'); if (lb) t = lb.innerText; }
      if (!t && el.closest) { var wl = el.closest('label'); if (wl) t = wl.innerText; }
      if (!t) t = el.name || '';
      return String(t).replace(/\s+/g, ' ').trim().substring(0, 80);
    }
    function labelOf(el) {
      var tg = el.tagName;
      if (tg === 'INPUT' && !/^(submit|button|reset)$/i.test(el.type || '')) return fieldLabel(el);
      if (tg === 'TEXTAREA' || tg === 'SELECT') return fieldLabel(el);
      var t = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').replace(/\s+/g, ' ').trim();
      if (!t) { var img = el.querySelector && el.querySelector('img[alt]'); if (img) t = img.alt; }
      return t.substring(0, 80);
    }
    var MEDIA = /\.(pdf|docx?|apk|zip|png|jpe?g|mp4)(\?|#|${'$'})/i;
    var HOT = /download|get link|continue|skip|proceed|next|generate|start|verify|unlock|click here|free|open|view|save|go to|sign.?in|log.?in|login|i am (a )?human/i;

    var nodes = document.querySelectorAll('a[href], button, [role="button"], input[type="submit"], input[type="button"], input:not([type="hidden"]):not([type="password"]):not([type="submit"]):not([type="button"]), textarea, select');
    var cands = [];
    for (var j = 0; j < nodes.length; j++) {
      var el = nodes[j];
      if (!visible(el) || el.disabled) continue;
      var label = labelOf(el);
      var href = el.tagName === 'A' ? (el.href || '') : '';
      var isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
      if (!label && !href && !isField) continue;
      var score = 0;
      if (HOT.test(label)) score += 3;
      if (MEDIA.test(href) || /download/i.test(href)) score += 4;
      if (el.tagName !== 'A') score += 1;
      var lowL = label.toLowerCase(), lowH = href.toLowerCase();
      for (var g = 0; g < GW.length; g++) { if (lowL.indexOf(GW[g]) >= 0) score += 3; if (lowH.indexOf(GW[g]) >= 0) score += 2; }
      if (isField) score += (/search|query|^q$/i.test((el.type || '') + ' ' + (el.name || '') + ' ' + label) ? 5 : 2);
      if (el.closest && el.closest('nav, header, [role="navigation"]')) score += 1;
      cands.push({ el: el, label: label, href: href, score: score, pos: j });
    }
    cands.sort(function (a, b) { return b.score - a.score || a.pos - b.pos; });
    cands = cands.slice(0, MAX_EL).sort(function (a, b) { return a.pos - b.pos; });

    var elements = [];
    for (var k = 0; k < cands.length; k++) {
      var c = cands[k], id = k + 1;
      c.el.setAttribute('data-jarvis-id', String(id));
      var hint = c.el.tagName.toLowerCase();
      if (c.el.id) hint += '#' + String(c.el.id).substring(0, 30);
      else if (c.el.classList && c.el.classList.length) hint += '.' + String(c.el.classList[0]).substring(0, 30);
      var tg = c.el.tagName.toLowerCase();
      var itype = tg === 'select' ? 'select' : (tg === 'textarea' ? 'textarea' : (tg === 'input' && !/^(submit|button|reset)$/i.test(c.el.type || '') ? (c.el.type || 'text').toLowerCase() : null));
      elements.push({ id: id, tag: tg, text: c.label, href: c.href ? c.href.substring(0, 200) : null, selectorHint: hint, inputType: itype });
    }

    var media = [], seen = {};
    var links = document.querySelectorAll('a[href]');
    for (var m = 0; m < links.length && media.length < 15; m++) {
      var h = links[m].href || '';
      if ((MEDIA.test(h) || /download/i.test(h)) && !seen[h]) { seen[h] = 1; media.push(h.substring(0, 200)); }
    }

    var head = text.substring(0, 4000);
    var timers = /\b\d+\s*(s|sec|seconds)\b/i.test(head) || /please wait/i.test(head);
    var captcha = !!document.querySelector(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare"], .g-recaptcha, .h-captcha, .cf-turnstile, [name="cf-turnstile-response"]'
    ) || /recaptcha|hcaptcha|cf-turnstile|verify you are human/i.test(head);

    var visual = !!document.querySelector('canvas, img, svg, [role="img"]');

    // Saved logins: is a sign-in form on screen? (a visible password field, or a lone username / e-mail field on a page that says sign in)
    var inputs = Array.prototype.slice.call(document.querySelectorAll('input:not([type="hidden"])')).filter(visible);
    var loginForm = inputs.some(function (e) { return e.type === 'password' && !e.disabled; });
    if (!loginForm && inputs.length > 0 && inputs.length <= 4) {
      loginForm = inputs.some(function (e) { return /username/.test(e.autocomplete || ''); }) ||
        (inputs.some(function (e) { return e.type === 'email'; }) && /sign.?in|log.?in|login/i.test((document.title || '') + ' ' + head.substring(0, 400)));
    }

    var out = { url: location.href.substring(0, 300), title: (document.title || '').substring(0, 120),
                visibleTextSummary: summary, interactiveElements: elements, mediaLinks: media,
                activeTimersDetected: timers, possibleCaptcha: captcha, visualHint: visual, loginFormVisible: loginForm, scroll: scrollInfo };
    var json = JSON.stringify(out);
    while (json.length > MAX_JSON && (out.interactiveElements.length > 10 || out.visibleTextSummary.length > 300)) {
      if (out.interactiveElements.length > 10) out.interactiveElements.length = Math.max(10, out.interactiveElements.length - 5);
      else out.visibleTextSummary = out.visibleTextSummary.substring(0, Math.max(300, out.visibleTextSummary.length - 200));
      json = JSON.stringify(out);
    }
    return json;
  } catch (e) {
    return JSON.stringify({ url: location.href, title: '', visibleTextSummary: 'DISTILL_ERROR: ' + String(e), interactiveElements: [], mediaLinks: [], activeTimersDetected: false, possibleCaptcha: false });
  }
})()
""".trimIndent()

    private val STOP = setOf("the", "and", "for", "from", "with", "that", "this", "get", "give", "find", "download", "open", "site", "website", "page", "please",
        "karo", "kar", "ke", "ka", "ki", "ko", "se", "me", "mein", "par", "hai", "aur", "wala", "wali", "mujhe", "batao", "bata", "dhundo", "liye")

    /** Key words of the user's goal (lower case, 3+ letters, no filler). The page script ranks links and fields that contain them first. */
    fun goalWords(goal: String): List<String> =
        Regex("[\\p{L}\\p{N}]{3,}").findAll(goal.lowercase()).map { it.value }.filter { it !in STOP }.distinct().take(14).toList()

    /** The distill script with the goal words set first. */
    fun distillScript(words: List<String>): String =
        if (words.isEmpty()) DISTILL_SCRIPT else "window.__jg = " + org.json.JSONArray(words).toString() + ";\n" + DISTILL_SCRIPT

    /** Types [text] into element [id] (never a password field). Returns OK / NOT_FOUND / BLOCKED_PASSWORD / NOT_TEXT / NO_OPTION. [submit] presses Enter / submits the form. */
    fun typeScript(id: Int, text: String, submit: Boolean): String = """
(function (id, v, sub) {
  try {
    var e = document.querySelector('[data-jarvis-id="' + id + '"]');
    if (!e) return 'NOT_FOUND';
    var t = String(e.type || '').toLowerCase();
    if (t === 'password') return 'BLOCKED_PASSWORD';
    try { e.scrollIntoView({ block: 'center' }); } catch (x) {}
    e.focus();
    if (e.tagName === 'SELECT') {
      var want = v.toLowerCase(), hit = null, i;
      for (i = 0; i < e.options.length && !hit; i++) { var o = e.options[i]; if ((o.text || '').trim().toLowerCase() === want || (o.value || '').toLowerCase() === want) hit = o; }
      for (i = 0; i < e.options.length && !hit; i++) { var o2 = e.options[i]; if ((o2.text || '').toLowerCase().indexOf(want) >= 0) hit = o2; }
      if (!hit) return 'NO_OPTION';
      e.value = hit.value;
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
      return 'OK';
    }
    if (t === 'checkbox' || t === 'radio' || t === 'button' || t === 'submit' || t === 'file') return 'NOT_TEXT';
    var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value');
    if (d && d.set) d.set.call(e, v); else e.value = v;
    e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
    if (sub) {
      var f = e.form || (e.closest && e.closest('form'));
      var o3 = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      var ok = e.dispatchEvent(new KeyboardEvent('keydown', o3));
      e.dispatchEvent(new KeyboardEvent('keypress', o3));
      e.dispatchEvent(new KeyboardEvent('keyup', o3));
      if (ok && f) { if (f.requestSubmit) f.requestSubmit(); else f.submit(); }
    }
    return 'OK';
  } catch (x) { return 'ERROR'; }
})($id, ${org.json.JSONObject.quote(text)}, $submit)
""".trimIndent()

    /** Scrolls one screen down. Returns OK, or END when the page is already at its bottom. */
    val SCROLL_SCRIPT: String = """
(function () {
  var before = window.pageYOffset || 0;
  window.scrollBy(0, Math.round((window.innerHeight || 600) * 0.85));
  var after = window.pageYOffset || 0;
  return after > before + 2 ? 'OK' : 'END';
})()
""".trimIndent()

    /** Phase 4: gives the element a helper script located (CSS [selector]) the id [id], so [clickScript] can click it. Returns OK / NOT_FOUND / BAD_SELECTOR. */
    fun tagScript(selector: String, id: Int): String = """
(function (sel, id) {
  try {
    var e = document.querySelector(sel);
    if (!e) return 'NOT_FOUND';
    var old = document.querySelectorAll('[data-jarvis-id="' + id + '"]');
    for (var i = 0; i < old.length; i++) old[i].removeAttribute('data-jarvis-id');
    e.setAttribute('data-jarvis-id', String(id));
    return 'OK';
  } catch (x) { return 'BAD_SELECTOR'; }
})(${org.json.JSONObject.quote(selector)}, $id)
""".trimIndent()

    /** Clicks element [id]; opens target=_blank links in the same view (the headless view has no second window). */
    fun clickScript(id: Int): String = """
(function (id) {
  var e = document.querySelector('[data-jarvis-id="' + id + '"]');
  if (!e) return 'NOT_FOUND';
  if (e.tagName === 'A' && e.target === '_blank') e.removeAttribute('target');
  try { e.scrollIntoView({ block: 'center' }); } catch (x) {}
  e.click();
  return 'OK';
})($id)
""".trimIndent()
}
