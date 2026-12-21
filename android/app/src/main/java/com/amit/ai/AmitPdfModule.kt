package com.amit.ai

import android.content.Intent
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.graphics.pdf.PdfRenderer
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.print.AmitHtmlPdfPrinter
import android.webkit.WebView
import android.webkit.WebViewClient
import com.facebook.react.bridge.UiThreadUtil
import android.net.Uri
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.LeadingMarginSpan
import android.text.style.StyleSpan
import android.text.style.TypefaceSpan
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.FileOutputStream

/**
 * Makes real PDFs on the phone from the chat's markdown-ish text.
 *
 * Text is laid out by Android's own StaticLayout, so Hindi (Devanagari) joins and
 * line breaks exactly as it does on screen; a hand-rolled PDF writer cannot do that.
 * Files go to filesDir/pdfs, which the existing FileProvider ("talkfile") already covers.
 */
class AmitPdfModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "AmitPdf"

  private val pageW = 595
  private val pageH = 842
  private val margin = 44
  private val textW get() = pageW - 2 * margin

  @ReactMethod
  fun createPdf(title: String, body: String, fileName: String, promise: Promise) {
    Thread {
      try {
        val dir = File(ctx.filesDir, "pdfs").apply { mkdirs() }
        var name = fileName.ifBlank { "document.pdf" }
        if (!name.endsWith(".pdf", true)) name += ".pdf"
        var out = File(dir, name)
        if (out.exists()) out = File(dir, "${System.currentTimeMillis()}-$name")
        val pages = render(title, body, out)
        val map = Arguments.createMap()
        map.putString("uri", "file://" + out.absolutePath)
        map.putString("name", out.name.replaceFirst(Regex("^\\d{10,}-"), ""))
        map.putInt("pages", pages)
        map.putDouble("size", out.length().toDouble())
        promise.resolve(map)
      } catch (e: Throwable) {
        promise.reject("pdf_failed", e.message ?: "PDF could not be created", e)
      }
    }.start()
  }

  /**
   * Renders an HTML document (the UPSC notes template) to an A4 PDF with the system WebView — fully offline.
   * Fonts are read from file:///android_asset/fonts (base URL below). JavaScript stays OFF: the template is static.
   * Falls back is the caller's job (pdfMake.ts uses the plain createPdf when this rejects).
   */
  @ReactMethod
  fun createHtmlPdf(html: String, fileName: String, promise: Promise) {
    UiThreadUtil.runOnUiThread {
      var web: WebView? = null
      val handler = Handler(Looper.getMainLooper())
      var finished = false
      fun cleanup() { try { web?.stopLoading(); web?.destroy() } catch (_: Throwable) {}; web = null }
      fun fail(code: String, msg: String, e: Throwable? = null) {
        if (finished) return
        finished = true
        handler.removeCallbacksAndMessages(null)
        cleanup()
        promise.reject(code, msg, e)
      }
      try {
        val dir = File(ctx.filesDir, "pdfs").apply { mkdirs() }
        var name = fileName.ifBlank { "document.pdf" }
        if (!name.endsWith(".pdf", true)) name += ".pdf"
        var out = File(dir, name)
        if (out.exists()) out = File(dir, "${System.currentTimeMillis()}-$name")
        val target = out

        val w = WebView(ctx)
        web = w
        w.settings.javaScriptEnabled = false
        w.settings.blockNetworkLoads = true // HTML is data: nothing may be fetched
        w.settings.allowContentAccess = false
        w.settings.allowFileAccess = true // android_asset fonts only
        w.layout(0, 0, 794, 1123) // A4 at 96 dpi; the print adapter re-lays out for the page anyway
        handler.postDelayed({ fail("pdf_timeout", "PDF बनाने में बहुत समय लगा।") }, 90_000)
        w.webViewClient = object : WebViewClient() {
          override fun onPageFinished(view: WebView, url: String?) {
            if (finished) return
            // one short beat so fonts finish decoding before layout
            handler.postDelayed({
              if (finished) return@postDelayed
              try {
                val adapter = view.createPrintDocumentAdapter(target.nameWithoutExtension)
                AmitHtmlPdfPrinter.print(adapter, target) { err ->
                  handler.post {
                    if (finished) return@post
                    if (err != null) return@post fail("pdf_failed", err.message ?: "PDF could not be created", err)
                    var pages = 0
                    try {
                      ParcelFileDescriptor.open(target, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                        PdfRenderer(pfd).use { pages = it.pageCount }
                      }
                    } catch (_: Throwable) {}
                    finished = true
                    handler.removeCallbacksAndMessages(null)
                    cleanup()
                    val map = Arguments.createMap()
                    map.putString("uri", "file://" + target.absolutePath)
                    map.putString("name", target.name.replaceFirst(Regex("^\\d{10,}-"), ""))
                    map.putInt("pages", pages)
                    map.putDouble("size", target.length().toDouble())
                    promise.resolve(map)
                  }
                }
              } catch (e: Throwable) {
                fail("pdf_failed", e.message ?: "PDF could not be created", e)
              }
            }, 300)
          }
        }
        w.loadDataWithBaseURL("file:///android_asset/", html, "text/html", "UTF-8", null)
      } catch (e: Throwable) {
        fail("pdf_failed", e.message ?: "PDF could not be created", e)
      }
    }
  }

  @ReactMethod
  fun openFile(fileUri: String, mime: String, promise: Promise) {
    try {
      val uri = contentUri(fileUri) ?: return promise.reject("no_file", "File not found")
      val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      if (intent.resolveActivity(ctx.packageManager) == null) {
        return promise.reject("no_viewer", "इस फोन में PDF खोलने वाला ऐप नहीं मिला। Share से भेज दें।")
      }
      ctx.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("open_failed", e.message, e)
    }
  }

  @ReactMethod
  fun shareFile(fileUri: String, mime: String, promise: Promise) {
    try {
      val uri = contentUri(fileUri) ?: return promise.reject("no_file", "File not found")
      val send = Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      val chooser = Intent.createChooser(send, null).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      ctx.startActivity(chooser)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("share_failed", e.message, e)
    }
  }

  private fun contentUri(fileUri: String): Uri? {
    val file = File(Uri.parse(fileUri).path ?: return null)
    if (!file.isFile) return null
    return FileProvider.getUriForFile(ctx, ctx.packageName + ".talkfile", file)
  }

  /* ------------------------------- rendering ------------------------------ */

  private class Pager(val doc: PdfDocument, val w: Int, val h: Int, val margin: Int) {
    var page: PdfDocument.Page? = null
    var canvas: Canvas? = null
    var y = margin.toFloat()
    var count = 0
    val footer = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 9f; color = 0xFF888888.toInt() }

    fun next() {
      finish()
      count++
      page = doc.startPage(PdfDocument.PageInfo.Builder(w, h, count).create())
      canvas = page!!.canvas
      y = margin.toFloat()
    }

    fun finish() {
      val p = page ?: return
      val label = count.toString()
      canvas!!.drawText(label, (w - footer.measureText(label)) / 2f, h - margin / 2f, footer)
      doc.finishPage(p)
      page = null
    }
  }

  private fun render(title: String, body: String, out: File): Int {
    val doc = PdfDocument()
    val pg = Pager(doc, pageW, pageH, margin)
    pg.next()

    val base = TextPaint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 12f; color = 0xFF111111.toInt() }
    fun sized(size: Float, bold: Boolean = false, mono: Boolean = false) = TextPaint(base).apply {
      textSize = size
      typeface = when {
        mono -> Typeface.MONOSPACE
        bold -> Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
        else -> Typeface.DEFAULT
      }
    }

    fun block(text: CharSequence, paint: TextPaint, before: Float = 0f, after: Float = 4f) {
      pg.y += before
      val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, textW)
          .setAlignment(Layout.Alignment.ALIGN_NORMAL)
          .setLineSpacing(0f, 1.25f)
          .setIncludePad(false)
          .build()
      for (i in 0 until layout.lineCount) {
        val top = layout.getLineTop(i)
        val bottom = layout.getLineBottom(i)
        if (pg.y + (bottom - top) > pageH - margin) pg.next()
        val c = pg.canvas!!
        c.save()
        c.translate(margin.toFloat(), pg.y - top)
        c.clipRect(0f, top.toFloat(), textW.toFloat(), bottom.toFloat())
        layout.draw(c)
        c.restore()
        pg.y += (bottom - top)
      }
      pg.y += after
    }

    fun rule() {
      if (pg.y + 10 > pageH - margin) pg.next()
      val p = Paint().apply { color = 0xFFBBBBBB.toInt(); strokeWidth = 0.8f }
      pg.canvas!!.drawLine(margin.toFloat(), pg.y + 4, (pageW - margin).toFloat(), pg.y + 4, p)
      pg.y += 10
    }

    if (title.isNotBlank()) {
      block(title.trim(), sized(20f, bold = true), after = 6f)
      rule()
    }

    var inCode = false
    for (raw in body.replace("\r\n", "\n").split("\n")) {
      val line = raw.trimEnd()
      if (line.trimStart().startsWith("```")) { inCode = !inCode; continue }
      if (inCode) { block(if (line.isEmpty()) " " else line, sized(10f, mono = true), after = 0f); continue }
      if (line.isBlank()) { pg.y += 6f; continue }
      val t = line.trim()
      if (Regex("^[-*_]{3,}$").matches(t)) { rule(); continue }
      val h = Regex("^(#{1,6})\\s+(.*)$").find(t)
      if (h != null) {
        val level = h.groupValues[1].length
        val size = when (level) { 1 -> 18f; 2 -> 15f; 3 -> 13.5f; else -> 12.5f }
        block(styled(h.groupValues[2], base), sized(size, bold = true), before = 8f, after = 3f)
        continue
      }
      if (t.startsWith("|")) {
        if (Regex("^\\|?[\\s:|-]+\\|?$").matches(t)) continue // table separator
        val cells = t.trim('|').split("|").map { it.trim() }
        block(styled(cells.joinToString("   |   "), base), sized(11f), after = 2f)
        continue
      }
      val bullet = Regex("^[-*•]\\s+(.*)$").find(t)
      val numbered = Regex("^(\\d{1,3}[.)])\\s+(.*)$").find(t)
      when {
        bullet != null -> block(hang("•  ", bullet.groupValues[1], base), sized(12f), after = 2f)
        numbered != null -> block(hang(numbered.groupValues[1] + "  ", numbered.groupValues[2], base), sized(12f), after = 2f)
        t.startsWith(">") -> block(styled(t.trimStart('>', ' '), base), sized(12f), after = 3f)
        else -> block(styled(t, base), sized(12f), after = 4f)
      }
    }

    pg.finish()
    FileOutputStream(out).use { doc.writeTo(it) }
    val pages = pg.count
    doc.close()
    return pages
  }

  /** `**bold**` and `code` become spans; everything else is plain text. */
  private fun styled(src: String, @Suppress("UNUSED_PARAMETER") base: TextPaint): SpannableStringBuilder {
    val sb = SpannableStringBuilder()
    val re = Regex("\\*\\*(.+?)\\*\\*|`([^`]+)`")
    var last = 0
    for (m in re.findAll(src)) {
      sb.append(src.substring(last, m.range.first))
      val start = sb.length
      if (m.groups[1] != null) {
        sb.append(m.groupValues[1])
        sb.setSpan(StyleSpan(Typeface.BOLD), start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      } else {
        sb.append(m.groupValues[2])
        sb.setSpan(TypefaceSpan("monospace"), start, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
      }
      last = m.range.last + 1
    }
    sb.append(src.substring(last))
    return sb
  }

  /** Marker + text with a hanging indent so wrapped lines sit under the text. */
  private fun hang(marker: String, text: String, base: TextPaint): SpannableStringBuilder {
    val sb = SpannableStringBuilder(marker)
    sb.append(styled(text, base))
    val indent = base.measureText(marker).toInt() + 2
    sb.setSpan(LeadingMarginSpan.Standard(0, indent), 0, sb.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    return sb
  }
}
