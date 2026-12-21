package android.print

import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import java.io.File

/**
 * Writes a WebView's content to a PDF file without showing the print dialog.
 *
 * Lives in package android.print on purpose: PrintDocumentAdapter's Layout/WriteResultCallback
 * have package-private constructors, so they can only be subclassed from this package.
 * This is the long-standing "PdfPrint" technique; it uses only public API.
 */
object AmitHtmlPdfPrinter {
  /**
   * A4 with the SAME margins as the template's @page rule (14mm sides, 22mm top, 20mm bottom; 1 mm = 39.37 mils).
   * WebView either takes the CSS @page margins (they win) or these — so the text never touches the page edge.
   */
  private fun a4Attributes(): PrintAttributes =
    PrintAttributes.Builder()
      .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
      .setResolution(PrintAttributes.Resolution("pdf", "pdf", 300, 300))
      .setMinMargins(PrintAttributes.Margins(551, 866, 551, 787))
      .build()

  fun print(adapter: PrintDocumentAdapter, out: File, onDone: (Throwable?) -> Unit) {
    val attrs = a4Attributes()
    adapter.onLayout(null, attrs, CancellationSignal(), object : PrintDocumentAdapter.LayoutResultCallback() {
      override fun onLayoutFinished(info: PrintDocumentInfo?, changed: Boolean) {
        try {
          val pfd = ParcelFileDescriptor.open(
            out, ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE,
          )
          adapter.onWrite(arrayOf(PageRange.ALL_PAGES), pfd, CancellationSignal(), object : PrintDocumentAdapter.WriteResultCallback() {
            override fun onWriteFinished(pages: Array<out PageRange>?) {
              try { pfd.close() } catch (_: Throwable) {}
              onDone(null)
            }
            override fun onWriteFailed(error: CharSequence?) {
              try { pfd.close() } catch (_: Throwable) {}
              onDone(RuntimeException(error?.toString() ?: "write failed"))
            }
            override fun onWriteCancelled() {
              try { pfd.close() } catch (_: Throwable) {}
              onDone(RuntimeException("write cancelled"))
            }
          })
        } catch (e: Throwable) {
          onDone(e)
        }
      }
      override fun onLayoutFailed(error: CharSequence?) = onDone(RuntimeException(error?.toString() ?: "layout failed"))
      override fun onLayoutCancelled() = onDone(RuntimeException("layout cancelled"))
    }, null)
  }
}
