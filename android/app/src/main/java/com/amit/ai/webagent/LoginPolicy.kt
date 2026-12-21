package com.amit.ai.webagent

import org.json.JSONObject

/**
 * One saved website account. The password lives only here (in memory, for the duration of a task) and is never
 * logged, never put in the page snapshot and never sent to Gemini: [toString] is masked on purpose.
 */
class LoginCredentials(val host: String, val username: String, private val password: String) {
    fun password(): String = password
    /** For logs: `a***@gmail.com` style; the password is never part of any log line. */
    fun maskedUser(): String = LoginPolicy.maskUser(username)
    override fun toString() = "LoginCredentials(host=$host, user=${maskedUser()}, password=***)"
}

/** Where the runner gets a saved login from. [CredentialVault] is the real one (encrypted); tests use a fake. */
interface CredentialSource {
    /** The saved login for the website that [url] belongs to (https only, exact host), or null. Never throws. */
    fun forUrl(url: String): LoginCredentials?
}

/** What the engine managed to do on the current page. */
enum class LoginOutcome {
    /** Username + password typed and the form submitted. */
    PASSWORD_SUBMITTED,
    /** Only a username / e-mail field was on the page (two-step login): typed and submitted, the password page comes next. */
    USERNAME_SUBMITTED,
    /** No usable login field on the page. */
    NO_FORM,
    /** The form would post the password to another website: nothing was typed. */
    UNSAFE_FORM,
    /** These hands cannot type into a page (tests / no WebView). */
    UNSUPPORTED,
}

/** Pure rules for the saved-login feature (no Android classes, unit-testable on the JVM). */
object LoginPolicy {
    /** A task may try to fill a login at most this many times (username step + password step + one spare). */
    const val MAX_ATTEMPTS_PER_TASK = 3

    /** `https://www.Example.com/login?x=1`, `example.com`, `example.com/path` -> `example.com`; blank / unusable -> null. */
    fun hostFromInput(input: String): String? {
        var s = input.trim()
        if (s.isEmpty()) return null
        if (!s.contains("://")) s = "https://$s"
        val h = DomainPlaybook.hostOf(s)
        if (h.isBlank() || !h.contains('.') || h.any { it.isWhitespace() }) return null
        return h
    }

    /** True only for an https page whose host is EXACTLY the saved host (a leading `www.` is ignored on both sides). */
    fun canUse(savedHost: String, pageUrl: String): Boolean {
        if (!pageUrl.trim().startsWith("https://", ignoreCase = true)) return false
        val h = DomainPlaybook.hostOf(pageUrl)
        return h.isNotBlank() && h == savedHost.trim().lowercase().removePrefix("www.")
    }

    /** `amit.sharma@gmail.com` -> `a***@gmail.com`, `9876543210` -> `9***0`. Never reveals more than the first and last character. */
    fun maskUser(u: String): String {
        val s = u.trim()
        if (s.isEmpty()) return "(empty)"
        val at = s.indexOf('@')
        return if (at > 0) s.first() + "***" + s.substring(at) else if (s.length <= 2) "***" else s.first() + "***" + s.last()
    }

    /**
     * Decides what the loop does when a login form is visible and a saved login exists.
     * [passwordSubmittedHere] = a password was already submitted on this host during this task: another password form
     * then means the site did not accept it, so the loop does NOT try again (no account lock-outs); the user takes over.
     */
    fun nextStep(attempts: Int, passwordSubmittedHere: Boolean): LoginStep = when {
        passwordSubmittedHere -> LoginStep.GIVE_UP_WRONG_PASSWORD
        attempts >= MAX_ATTEMPTS_PER_TASK -> LoginStep.GIVE_UP_TOO_MANY
        else -> LoginStep.FILL
    }

    enum class LoginStep { FILL, GIVE_UP_WRONG_PASSWORD, GIVE_UP_TOO_MANY }
}

/**
 * Scripts run by the engine (never by Gemini). The credentials are inserted as JSON string literals, so quotes or
 * `</script>` in a password cannot break out of the script. NOTE: keep `$` out of these scripts (Kotlin raw string).
 */
object LoginScript {
    const val SUBMIT_ATTR = "data-jarvis-submit"

    /**
     * Fills the visible login form and tags its submit button. Returns one of PASSWORD_READY / USERNAME_READY / NO_FORM / UNSAFE_FORM.
     * UNSAFE_FORM = the form's action points to a different website, so the password is not typed at all.
     */
    fun fillScript(username: String, password: String): String = """
(function (U, P) {
  try {
    function vis(el) {
      var r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return false;
      var cs = window.getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    }
    function norm(h) { return String(h || '').toLowerCase().replace(/^www\./, ''); }
    function sameSite(a, b) { a = norm(a); b = norm(b); return a === b || a.endsWith('.' + b) || b.endsWith('.' + a); }
    function setVal(el, v) {
      el.focus();
      var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (d && d.set) d.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    var old = document.querySelectorAll('[$SUBMIT_ATTR]');
    for (var i = 0; i < old.length; i++) old[i].removeAttribute('$SUBMIT_ATTR');

    var all = Array.prototype.slice.call(document.querySelectorAll('input'));
    var pw = all.filter(function (e) { return e.type === 'password' && vis(e) && !e.disabled; })[0] || null;
    var scope = pw ? (pw.form || pw.closest('form') || document) : document;
    var users = Array.prototype.slice.call(scope.querySelectorAll('input')).filter(function (e) {
      var t = (e.type || 'text').toLowerCase();
      return (t === 'text' || t === 'email' || t === 'tel' || t === 'number') && vis(e) && !e.disabled && !e.readOnly;
    });
    var user = null;
    if (users.length) {
      var pref = users.filter(function (e) {
        return /username|email/.test(e.autocomplete || '') || /user|email|login|phone|mobile|mail|id/i.test((e.name || '') + ' ' + (e.id || '') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.placeholder || ''));
      });
      user = pref.length ? pref[0] : (pw ? users[0] : null);     // without a password field only a field that looks like a username / e-mail counts
      if (pw) {                      // the field closest BEFORE the password field
        var before = users.filter(function (e) { return e.compareDocumentPosition(pw) & Node.DOCUMENT_POSITION_FOLLOWING; });
        if (before.length) user = before[before.length - 1];
      }
    }
    if (!pw && !user) return 'NO_FORM';

    var form = (pw || user).form || (pw || user).closest('form');
    if (form) {
      var act = form.getAttribute('action');
      if (act) {
        var u; try { u = new URL(act, location.href); } catch (e) { return 'UNSAFE_FORM'; }
        if (u.protocol !== 'https:' || !sameSite(u.hostname, location.hostname)) return 'UNSAFE_FORM';
      }
    }
    if (user) setVal(user, U);
    if (pw) setVal(pw, P);

    var root = form || (pw || user).parentElement;
    for (var up = 0; !form && root && root.parentElement && up < 4; up++) { if (root.querySelector('button, input[type=submit], [role=button]')) break; root = root.parentElement; }
    var btns = root ? Array.prototype.slice.call(root.querySelectorAll('button, input[type=submit], [role=button]')).filter(function (b) { return vis(b) && !b.disabled; }) : [];
    var submit = btns.filter(function (b) { return b.type === 'submit'; })[0] || btns.filter(function (b) { return /sign.?in|log.?in|login|continue|next|submit|proceed/i.test((b.innerText || b.value || b.getAttribute('aria-label') || '')); })[0] || null;
    if (submit) submit.setAttribute('$SUBMIT_ATTR', '1');
    return pw ? 'PASSWORD_READY' : 'USERNAME_READY';
  } catch (e) { return 'NO_FORM'; }
})(${JSONObject.quote(username)}, ${JSONObject.quote(password)})
""".trimIndent()

    /** Clicks the tagged submit button, or submits the form / presses Enter in the field. Contains no credentials. */
    val SUBMIT_SCRIPT: String = """
(function () {
  try {
    var b = document.querySelector('[$SUBMIT_ATTR]');
    if (b) { b.removeAttribute('$SUBMIT_ATTR'); b.click(); return 'CLICKED'; }
    var f = document.activeElement && (document.activeElement.form || document.activeElement.closest('form'));
    if (f) { if (f.requestSubmit) f.requestSubmit(); else f.submit(); return 'SUBMITTED'; }
    if (document.activeElement) {
      var o = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true };
      document.activeElement.dispatchEvent(new KeyboardEvent('keydown', o));
      document.activeElement.dispatchEvent(new KeyboardEvent('keyup', o));
      return 'ENTER';
    }
    return 'NOTHING';
  } catch (e) { return 'NOTHING'; }
})()
""".trimIndent()

    fun parseFill(raw: String?): LoginOutcome? = when (raw) {
        "PASSWORD_READY" -> LoginOutcome.PASSWORD_SUBMITTED
        "USERNAME_READY" -> LoginOutcome.USERNAME_SUBMITTED
        "UNSAFE_FORM" -> LoginOutcome.UNSAFE_FORM
        "NO_FORM" -> LoginOutcome.NO_FORM
        else -> null
    }
}
