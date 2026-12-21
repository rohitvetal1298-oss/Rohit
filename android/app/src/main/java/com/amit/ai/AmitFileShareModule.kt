package com.amit.ai

import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File

class AmitFileProvider : FileProvider()

/** Hands the saved project file straight to another app, so no file manager is needed. */
class AmitFileShareModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "AmitFileShare"

  /** A delay that still fires while AmitAI is in the background (JS timers do not). */
  @ReactMethod
  fun sleep(ms: Double, promise: Promise) {
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ promise.resolve(true) }, ms.toLong())
  }

  @ReactMethod
  fun shareTo(fileUri: String, mime: String, pkg: String, promise: Promise) {
    try {
      val file = File(Uri.parse(fileUri).path ?: "")
      if (!file.isFile) return promise.reject("no_file", "Saved file not found. Upload it again.")
      val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".talkfile", file)
      for (type in listOf(mime, "application/octet-stream", "*/*")) {
        val intent = Intent(Intent.ACTION_SEND).setType(type).setPackage(pkg)
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        if (intent.resolveActivity(ctx.packageManager) != null) {
          ctx.startActivity(intent)
          return promise.resolve(true)
        }
      }
      promise.reject("unsupported", "ChatGPT does not accept this file type through Share.")
    } catch (e: Exception) {
      promise.reject("share_failed", e.message, e)
    }
  }
}
