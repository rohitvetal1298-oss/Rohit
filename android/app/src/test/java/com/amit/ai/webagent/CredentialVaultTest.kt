package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CredentialVaultTest {
    private class MemStore : IndexStore { var json: String? = null; override fun load() = json; override fun save(json: String) { this.json = json } }
    /** Reversible fake so the test needs no Android Keystore. */
    private class FakeBox : SecretBox {
        override fun encrypt(plain: String) = "enc:" + plain.reversed()
        override fun decrypt(token: String) = token.removePrefix("enc:").reversed()
    }

    @Test fun savesAndReturnsTheLoginOnlyForTheExactHttpsHost() {
        val v = CredentialVault(MemStore(), FakeBox())
        assertEquals("example.com", v.save("https://www.example.com/login", " amit@x.com ", "pw123"))
        val c = v.forUrl("https://example.com/account")
        assertNotNull(c); assertEquals("amit@x.com", c!!.username); assertEquals("pw123", c.password())
        assertNull(v.forUrl("http://example.com/account"))
        assertNull(v.forUrl("https://evil.test/example.com"))
        assertTrue(v.has("https://example.com/x")); assertFalse(v.has("https://other.com/"))
    }

    @Test fun theFileHoldsNoPlainPasswordAndTheListHidesIt() {
        val store = MemStore(); val v = CredentialVault(store, FakeBox())
        v.save("example.com", "amit", "Sup3rSecret")
        assertFalse(store.json!!.contains("Sup3rSecret"))
        val l = v.list(); assertEquals(1, l.size); assertEquals("example.com", l[0].host)
        assertFalse(l[0].toJson().toString().contains("Sup3rSecret"))
    }

    @Test fun savingAgainReplacesAndRemoveWorks() {
        val v = CredentialVault(MemStore(), FakeBox())
        v.save("example.com", "old", "p1"); v.save("example.com", "new", "p2")
        assertEquals(1, v.list().size); assertEquals("new", v.forUrl("https://example.com/")!!.username)
        assertTrue(v.remove("example.com")); assertFalse(v.remove("example.com")); assertNull(v.forUrl("https://example.com/"))
    }

    @Test fun rejectsBadInput() {
        val v = CredentialVault(MemStore(), FakeBox())
        listOf(Triple("", "u", "p"), Triple("example.com", " ", "p"), Triple("example.com", "u", "")).forEach { (h, u, p) ->
            try { v.save(h, u, p); throw AssertionError("should have been rejected: $h/$u") } catch (_: IllegalArgumentException) {}
        }
    }

    @Test fun aBrokenKeyOrFileMeansNoLoginNotACrash() {
        val broken = object : SecretBox { override fun encrypt(plain: String) = "x"; override fun decrypt(token: String): String = throw IllegalStateException("key lost") }
        val v = CredentialVault(MemStore(), broken); v.save("example.com", "u", "p")
        assertNull(v.forUrl("https://example.com/"))
        val store = MemStore().also { it.json = "{not json" }
        assertTrue(CredentialVault(store, FakeBox()).list().isEmpty())
    }
}
