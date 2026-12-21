package com.amit.ai.webagent

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Encrypts / decrypts one secret. [KeystoreSecretBox] is the real one; tests use a reversible fake. */
interface SecretBox {
    fun encrypt(plain: String): String
    fun decrypt(token: String): String
}

/**
 * AES-256-GCM with a key that lives in the Android Keystore (hardware-backed where the phone has it) and can never be
 * exported. A fresh random IV per value; the token is `base64(iv):base64(ciphertext)`.
 * No extra library needed (no androidx.security-crypto).
 */
class KeystoreSecretBox(private val alias: String = "amitai_webagent_vault_v1") : SecretBox {
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build())
        return gen.generateKey()
    }

    override fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, key())
        val ct = c.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
    }

    override fun decrypt(token: String): String {
        val iv = Base64.decode(token.substringBefore(':'), Base64.NO_WRAP)
        val ct = Base64.decode(token.substringAfter(':'), Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
        return String(c.doFinal(ct), Charsets.UTF_8)
    }
}

/** What the Settings screen may see: never the password. */
data class SavedLogin(val host: String, val username: String, val updatedAt: Long) {
    fun toJson(): JSONObject = JSONObject().put("host", host).put("username", username).put("updatedAt", updatedAt)
}

/**
 * Website logins the user saved on purpose (Settings -> Web access -> Website logins).
 *  - Passwords are stored only as Keystore-encrypted tokens in one small JSON file in the app's private storage
 *    (the app has allowBackup=false, and the ciphertext is useless without this phone's Keystore key).
 *  - A login is offered only to an https page whose host is exactly the saved host ([LoginPolicy.canUse]).
 *  - Nothing here ever returns, logs or exposes a password except [forUrl], whose only caller is the engine that types it.
 */
class CredentialVault(private val store: IndexStore, private val box: SecretBox) : CredentialSource {
    private class Entry(val host: String, val username: String, val pwToken: String, val updatedAt: Long)

    @Synchronized private fun load(): List<Entry> = try {
        val arr = JSONObject(store.load() ?: "{}").optJSONArray("logins") ?: JSONArray()
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            val h = o.optString("host"); val t = o.optString("pw")
            if (h.isBlank() || t.isBlank()) null else Entry(h, o.optString("user"), t, o.optLong("updatedAt"))
        }
    } catch (_: Exception) { emptyList() }

    @Synchronized private fun persist(all: List<Entry>) {
        val arr = JSONArray()
        all.forEach { arr.put(JSONObject().put("host", it.host).put("user", it.username).put("pw", it.pwToken).put("updatedAt", it.updatedAt)) }
        store.save(JSONObject().put("v", 1).put("logins", arr).toString())
    }

    /** Saves (or replaces) the login of [hostInput] (a host or a full URL). Returns the normalized host, or throws IllegalArgumentException. */
    @Synchronized fun save(hostInput: String, username: String, password: String, now: Long = System.currentTimeMillis()): String {
        val host = LoginPolicy.hostFromInput(hostInput) ?: throw IllegalArgumentException("Please give the website address, e.g. example.com")
        if (username.isBlank()) throw IllegalArgumentException("Username / e-mail is empty")
        if (password.isEmpty()) throw IllegalArgumentException("Password is empty")
        val token = box.encrypt(password)
        persist(load().filterNot { it.host == host } + Entry(host, username.trim(), token, now))
        return host
    }

    @Synchronized fun remove(hostInput: String): Boolean {
        val host = LoginPolicy.hostFromInput(hostInput) ?: return false
        val all = load()
        val left = all.filterNot { it.host == host }
        if (left.size == all.size) return false
        persist(left)
        return true
    }

    @Synchronized fun list(): List<SavedLogin> = load().map { SavedLogin(it.host, it.username, it.updatedAt) }.sortedBy { it.host }

    /** Cheap check that needs no decryption (used to tell the Brain "a saved login exists here"). */
    @Synchronized fun has(url: String): Boolean = load().any { LoginPolicy.canUse(it.host, url) }

    @Synchronized override fun forUrl(url: String): LoginCredentials? = try {
        load().firstOrNull { LoginPolicy.canUse(it.host, url) }?.let { LoginCredentials(it.host, it.username, box.decrypt(it.pwToken)) }
    } catch (_: Throwable) { null }       // a lost Keystore key (restored phone) = no login, never a crash

}
