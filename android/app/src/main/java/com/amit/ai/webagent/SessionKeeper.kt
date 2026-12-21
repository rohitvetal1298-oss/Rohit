package com.amit.ai.webagent

/**
 * Pure helpers (no Android classes) for "stay logged in": the cookies of websites that have a saved login survive the
 * zero-trust wipe, everything else is still wiped. [EphemeralSession.wipe] does the actual CookieManager calls.
 */
object SessionKeeper {
    /** Restored cookies live this long; the website's own server-side session expiry still applies. */
    const val MAX_AGE_SECONDS = 30L * 24 * 3600

    /** `a=b; c=d` (what CookieManager.getCookie returns) -> [(a,b),(c,d)]. Blank / malformed parts are dropped. */
    fun parse(header: String?): List<Pair<String, String>> =
        header.orEmpty().split(';').mapNotNull { part ->
            val i = part.indexOf('=')
            if (i <= 0) null else part.substring(0, i).trim() to part.substring(i + 1).trim()
        }.filter { it.first.isNotEmpty() }

    /** Cookies of the bare host and its `www.` twin, merged by name (the www one wins), for one saved host. */
    fun merge(bare: List<Pair<String, String>>, www: List<Pair<String, String>>): List<Pair<String, String>> =
        (bare.associate { it } + www.associate { it }).toList()

    /** A Set-Cookie line for `https://[host]`. `__Host-` cookies must not carry a Domain attribute. */
    fun setCookieLine(host: String, name: String, value: String): String =
        "$name=$value; " + (if (name.startsWith("__Host-")) "" else "Domain=$host; ") + "Path=/; Secure; Max-Age=$MAX_AGE_SECONDS"
}
