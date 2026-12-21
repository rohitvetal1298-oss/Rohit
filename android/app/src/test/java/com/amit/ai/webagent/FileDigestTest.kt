package com.amit.ai.webagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.Random
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class FileDigestTest {
    private fun tmp(name: String, bytes: ByteArray): File = File.createTempFile("sov", "_$name").also { it.deleteOnExit(); it.writeBytes(bytes) }

    @Test fun `sha256 matches the published vectors`() {
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", FileDigest.sha256Hex("abc".toByteArray()))
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", FileDigest.sha256Hex(ByteArray(0)))
    }

    @Test fun `streaming a file gives the same hash as hashing the bytes`() {
        val data = ByteArray(300_000).also { Random(7).nextBytes(it) }
        assertEquals(FileDigest.sha256Hex(data), FileDigest.sha256Hex(tmp("big.bin", data)))
    }

    @Test fun `an html page wearing a pdf name is rejected`() {
        val html = ("<!DOCTYPE html><html><body>404 Not Found" + " ".repeat(2000) + "</body></html>").toByteArray()
        val o = FileInspector.inspect(tmp("notice.pdf", html).path, true)
        assertTrue(o.getBoolean("exists")); assertFalse(o.getBoolean("ok"))
        assertTrue(o.getString("reason").contains("HTML"))
    }

    @Test fun `a real looking pdf passes and is hashed`() {
        val pdf = ("%PDF-1.7\n" + "x".repeat(2000) + "\n%%EOF").toByteArray()
        val f = tmp("notice.pdf", pdf)
        val o = FileInspector.inspect(f.path, true)
        assertTrue(o.getBoolean("ok"))
        assertEquals(FileDigest.sha256Hex(pdf), o.getString("sha256"))
        assertEquals(pdf.size.toLong(), o.getLong("sizeBytes"))
    }

    @Test fun `a zip without AndroidManifest is not an apk`() {
        val f = File.createTempFile("sov", "_fake.apk").also { it.deleteOnExit() }
        ZipOutputStream(f.outputStream()).use { z ->
            z.putNextEntry(ZipEntry("readme.txt")); z.write(ByteArray(70_000).also { Random(3).nextBytes(it) }); z.closeEntry()
        }
        val o = FileInspector.inspect(f.path, true)
        assertFalse(o.getBoolean("ok"))
        assertTrue(o.getString("reason").contains("AndroidManifest"))
    }

    @Test fun `a missing file reports exists=false`() {
        val o = FileInspector.inspect("/no/such/file.pdf", true)
        assertFalse(o.getBoolean("exists")); assertFalse(o.getBoolean("ok"))
    }
}
