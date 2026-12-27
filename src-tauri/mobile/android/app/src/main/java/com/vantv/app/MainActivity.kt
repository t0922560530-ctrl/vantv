package com.vantv.app

import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebView
import android.widget.Toast
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // Enable edge-to-edge display
    WindowCompat.setDecorFitsSystemWindows(window, false)

    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.hide(WindowInsetsCompat.Type.systemBars())
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(AndroidDownloadBridge(this), "AndroidBridge")
    webView.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
      if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) {
        try {
          val fileName = URLUtil.guessFileName(url, contentDisposition, mimetype)
          val request = DownloadManager.Request(Uri.parse(url))
          if (!mimetype.isNullOrBlank()) {
            request.setMimeType(mimetype)
          }
          if (!userAgent.isNullOrBlank()) {
            request.addRequestHeader("User-Agent", userAgent)
          }
          request.setTitle(fileName)
          request.setDescription("vantv 正在下载")
          request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          request.setDestinationInExternalPublicDir(
            Environment.DIRECTORY_DOWNLOADS,
            "vantv/$fileName"
          )
          val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
          dm.enqueue(request)
          runOnUiThread {
            Toast.makeText(this, "已开始下载: $fileName", Toast.LENGTH_SHORT).show()
          }
        } catch (e: Exception) {
          runOnUiThread {
            Toast.makeText(this, "下载失败: ${e.message}", Toast.LENGTH_LONG).show()
          }
        }
      }
    }
  }
}

class AndroidDownloadBridge(private val activity: Activity) {

  @JavascriptInterface
  fun isAvailable(): Boolean = true

  @JavascriptInterface
  fun saveBase64File(
    base64Data: String,
    fileName: String,
    mimeType: String,
    targetType: String
  ): String {
    return try {
      val cleanBase64 = base64Data.substringAfter(",", base64Data).trim()
      val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
      val safeName = sanitizeFileName(fileName)
      val effectiveMime = mimeType.ifBlank { "application/octet-stream" }
      val result = ByteArrayInputStream(bytes).use { input ->
        saveStreamToStorage(input, safeName, effectiveMime, targetType)
      }
      JSONObject().apply {
        put("ok", true)
        put("path", result.first)
        put("uri", result.second)
        put("fileName", safeName)
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "保存文件失败")
      }.toString()
    }
  }

  @JavascriptInterface
  fun saveLocalFileToMediaStore(
    sourcePath: String,
    fileName: String,
    mimeType: String,
    targetType: String
  ): String {
    return try {
      val srcFile = File(sourcePath)
      if (!srcFile.exists() || !srcFile.isFile) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "临时下载文件不存在")
        }.toString()
      }
      val cacheRoot = activity.cacheDir.canonicalPath
      val srcCanonical = srcFile.canonicalPath
      if (!srcCanonical.startsWith(cacheRoot)) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "无效的临时文件路径")
        }.toString()
      }

      val safeName = sanitizeFileName(fileName)
      val effectiveMime = mimeType.ifBlank { "application/octet-stream" }
      val result = FileInputStream(srcFile).use { input ->
        saveStreamToStorage(input, safeName, effectiveMime, targetType)
      }
      // Clean up cache temp file after successful transfer
      srcFile.delete()

      JSONObject().apply {
        put("ok", true)
        put("path", result.first)
        put("uri", result.second)
        put("fileName", safeName)
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "保存到系统下载目录失败")
      }.toString()
    }
  }

  @JavascriptInterface
  fun copyToClipboard(text: String): Boolean {
    return try {
      val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
      val clip = ClipData.newPlainText("vantv", text)
      clipboard.setPrimaryClip(clip)
      true
    } catch (e: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun openExternalUrl(url: String): Boolean {
    return try {
      val trimmed = url.trim()
      if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
        return false
      }
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(trimmed)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(intent)
      true
    } catch (e: Exception) {
      false
    }
  }

  private fun sanitizeFileName(name: String): String {
    val cleaned = name.replace(Regex("[/\\\\:*?\"<>|\\r\\n\\t]"), "_").trim().trim('.')
    return if (cleaned.isEmpty()) "vantv_download" else cleaned.take(100)
  }

  private fun saveStreamToStorage(
    input: InputStream,
    fileName: String,
    mimeType: String,
    targetType: String
  ): Pair<String, String> {
    val isPictures = targetType.equals("pictures", ignoreCase = true)

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = activity.contentResolver
      val collection = if (isPictures) {
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI
      } else {
        MediaStore.Downloads.EXTERNAL_CONTENT_URI
      }
      val relativeDir = if (isPictures) {
        "${Environment.DIRECTORY_PICTURES}/vantv"
      } else {
        "${Environment.DIRECTORY_DOWNLOADS}/vantv"
      }

      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
        put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
        put(MediaStore.MediaColumns.RELATIVE_PATH, relativeDir)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }

      val uri = resolver.insert(collection, values)
        ?: throw IllegalStateException("无法在系统存储中创建文件")

      try {
        resolver.openOutputStream(uri)?.use { out ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            out.write(buffer, 0, read)
          }
          out.flush()
        } ?: throw IllegalStateException("无法打开系统存储输出流")

        val doneValues = ContentValues().apply {
          put(MediaStore.MediaColumns.IS_PENDING, 0)
        }
        resolver.update(uri, doneValues, null, null)
        return Pair("$relativeDir/$fileName", uri.toString())
      } catch (e: Exception) {
        resolver.delete(uri, null, null)
        throw e
      }
    } else {
      val envDir = if (isPictures) Environment.DIRECTORY_PICTURES else Environment.DIRECTORY_DOWNLOADS
      @Suppress("DEPRECATION")
      val publicRoot = Environment.getExternalStoragePublicDirectory(envDir)
      val publicDir = File(publicRoot, "vantv")
      val targetDir = if ((publicDir.exists() || publicDir.mkdirs()) && publicDir.canWrite()) {
        publicDir
      } else {
        val fallback = File(activity.getExternalFilesDir(envDir), "vantv")
        fallback.mkdirs()
        fallback
      }

      val destFile = ensureUniqueFile(targetDir, fileName)
      FileOutputStream(destFile).use { out ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read == -1) break
          out.write(buffer, 0, read)
        }
        out.flush()
      }

      MediaScannerConnection.scanFile(
        activity,
        arrayOf(destFile.absolutePath),
        arrayOf(mimeType),
        null
      )
      return Pair(destFile.absolutePath, Uri.fromFile(destFile).toString())
    }
  }

  private fun ensureUniqueFile(dir: File, fileName: String): File {
    var candidate = File(dir, fileName)
    if (!candidate.exists()) return candidate
    val dotIdx = fileName.lastIndexOf('.')
    val stem = if (dotIdx > 0) fileName.substring(0, dotIdx) else fileName
    val ext = if (dotIdx > 0) fileName.substring(dotIdx) else ""
    for (i in 1..9999) {
      candidate = File(dir, "$stem ($i)$ext")
      if (!candidate.exists()) return candidate
    }
    return File(dir, "${stem}_${System.currentTimeMillis()}$ext")
  }
}
