package com.vantv.app

import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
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
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.util.Locale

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
          request.setDescription("vantv 正在下載")
          request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
          request.setDestinationInExternalPublicDir(
            Environment.DIRECTORY_DOWNLOADS,
            "vantv/$fileName"
          )
          val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
          dm.enqueue(request)
          runOnUiThread {
            Toast.makeText(this, "已開始下載: $fileName", Toast.LENGTH_SHORT).show()
          }
        } catch (e: Exception) {
          runOnUiThread {
            Toast.makeText(this, "下載失敗: ${e.message}", Toast.LENGTH_LONG).show()
          }
        }
      }
    }
  }
}

class AndroidDownloadBridge(private val activity: Activity) {

  private val videoExtensions = setOf("ts", "mp4", "mkv", "webm", "mov", "m4v", "flv", "avi", "3gp")

  private fun isVideoFile(name: String, mimeType: String?): Boolean {
    val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
    if (ext in videoExtensions) return true
    if (!mimeType.isNullOrBlank() && mimeType.lowercase(Locale.ROOT).startsWith("video/")) {
      return !name.lowercase(Locale.ROOT).endsWith(".json")
    }
    return false
  }

  private fun guessVideoMime(name: String, mimeType: String?): String {
    if (!mimeType.isNullOrBlank() && mimeType.startsWith("video/")) return mimeType
    return when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
      "mp4", "m4v" -> "video/mp4"
      "ts" -> "video/mp2t"
      "mkv" -> "video/x-matroska"
      "webm" -> "video/webm"
      "mov" -> "video/quicktime"
      else -> "video/*"
    }
  }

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
        put("error", e.message ?: "儲存檔案失敗")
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
          put("error", "暫存下載檔案不存在")
        }.toString()
      }
      val cacheRoot = activity.cacheDir.canonicalPath
      val srcCanonical = srcFile.canonicalPath
      if (!srcCanonical.startsWith(cacheRoot)) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "無效的暫存檔案路徑")
        }.toString()
      }

      val safeName = sanitizeFileName(fileName)
      val effectiveMime = mimeType.ifBlank { "application/octet-stream" }
      val fileSize = srcFile.length()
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
        put("size", fileSize)
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "儲存至系統下載目錄失敗")
      }.toString()
    }
  }

  @JavascriptInterface
  fun listDownloadedVideos(): String {
    return try {
      val items = mutableListOf<JSONObject>()

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val resolver = activity.contentResolver
        val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
        val projection = arrayOf(
          MediaStore.MediaColumns._ID,
          MediaStore.MediaColumns.DISPLAY_NAME,
          MediaStore.MediaColumns.SIZE,
          MediaStore.MediaColumns.MIME_TYPE,
          MediaStore.MediaColumns.DATE_MODIFIED,
          MediaStore.MediaColumns.DATE_ADDED,
          MediaStore.MediaColumns.RELATIVE_PATH,
          MediaStore.MediaColumns.IS_PENDING
        )
        val selection = "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ? AND ${MediaStore.MediaColumns.IS_PENDING} = 0"
        val selectionArgs = arrayOf("${Environment.DIRECTORY_DOWNLOADS}/vantv%")
        val sortOrder = "${MediaStore.MediaColumns.DATE_MODIFIED} DESC"

        resolver.query(collection, projection, selection, selectionArgs, sortOrder)?.use { cursor ->
          val idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID)
          val nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME)
          val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE)
          val mimeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE)
          val modCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_MODIFIED)
          val addCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED)
          val relCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.RELATIVE_PATH)

          while (cursor.moveToNext()) {
            val id = cursor.getLong(idCol)
            val name = cursor.getString(nameCol) ?: continue
            val size = cursor.getLong(sizeCol)
            val mime = cursor.getString(mimeCol)
            if (size <= 0L || !isVideoFile(name, mime)) continue

            val modSec = cursor.getLong(modCol)
            val addSec = cursor.getLong(addCol)
            val modifiedMs = (if (modSec > 0) modSec else addSec) * 1000L
            val relPath = (cursor.getString(relCol) ?: "${Environment.DIRECTORY_DOWNLOADS}/vantv/").trimEnd('/')
            val contentUri = ContentUris.withAppendedId(collection, id).toString()

            items.add(JSONObject().apply {
              put("id", contentUri)
              put("name", name)
              put("path", "$relPath/$name")
              put("uri", contentUri)
              put("size", size)
              put("modifiedMs", modifiedMs)
              put("mimeType", guessVideoMime(name, mime))
            })
          }
        }
      } else {
        val dirs = mutableListOf<File>()
        @Suppress("DEPRECATION")
        val publicDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "vantv")
        if (publicDir.exists() && publicDir.isDirectory) dirs.add(publicDir)
        val appDir = File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "vantv")
        if (appDir.exists() && appDir.isDirectory && appDir.canonicalPath != publicDir.canonicalPath) {
          dirs.add(appDir)
        }

        val files = dirs.flatMap { it.listFiles()?.toList() ?: emptyList() }
          .filter { it.isFile && it.length() > 0L && isVideoFile(it.name, null) }
          .sortedByDescending { it.lastModified() }

        for (file in files) {
          items.add(JSONObject().apply {
            put("id", file.absolutePath)
            put("name", file.name)
            put("path", file.absolutePath)
            put("uri", Uri.fromFile(file).toString())
            put("size", file.length())
            put("modifiedMs", file.lastModified())
            put("mimeType", guessVideoMime(file.name, null))
          })
        }
      }

      val arr = JSONArray()
      items.forEach { arr.put(it) }
      JSONObject().apply {
        put("ok", true)
        put("items", arr)
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "讀取下載清單失敗")
        put("items", JSONArray())
      }.toString()
    }
  }

  @JavascriptInterface
  fun openDownloadedVideo(uriOrPath: String, mimeType: String): String {
    return try {
      val trimmed = uriOrPath.trim()
      if (trimmed.isEmpty()) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "影片路徑為空")
        }.toString()
      }

      val targetUri: Uri = when {
        trimmed.startsWith("content://") -> Uri.parse(trimmed)
        trimmed.startsWith("file://") -> {
          val file = File(Uri.parse(trimmed).path ?: "")
          FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        }
        else -> {
          val file = File(trimmed)
          FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
        }
      }

      val effectiveMime = mimeType.ifBlank { "video/*" }
      val primaryIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(targetUri, effectiveMime)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      }

      try {
        activity.startActivity(primaryIntent)
      } catch (_: Exception) {
        val fallbackIntent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(targetUri, "video/*")
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val chooser = Intent.createChooser(fallbackIntent, "選擇影片播放器").apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(chooser)
      }

      JSONObject().apply {
        put("ok", true)
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "找不到可開啟此影片的播放器")
      }.toString()
    }
  }

  @JavascriptInterface
  fun deleteDownloadedVideo(uriOrPath: String): String {
    return try {
      val trimmed = uriOrPath.trim()
      if (trimmed.isEmpty()) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "無效的影片識別碼")
        }.toString()
      }

      var deleted = false
      if (trimmed.startsWith("content://")) {
        val uri = Uri.parse(trimmed)
        val rows = activity.contentResolver.delete(uri, null, null)
        deleted = rows > 0
      } else {
        val rawPath = if (trimmed.startsWith("file://")) Uri.parse(trimmed).path ?: "" else trimmed
        val file = File(rawPath)
        val canonTarget = file.canonicalPath
        @Suppress("DEPRECATION")
        val allowedRoots = listOfNotNull(
          File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "vantv").canonicalPath,
          activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.let { File(it, "vantv").canonicalPath }
        )
        if (allowedRoots.any { root -> canonTarget.startsWith(root) } && file.exists() && file.isFile) {
          deleted = file.delete()
          if (deleted) {
            MediaScannerConnection.scanFile(activity, arrayOf(file.absolutePath), null, null)
          }
        }
      }

      JSONObject().apply {
        put("ok", deleted)
        if (!deleted) put("error", "無法刪除檔案或檔案已不存在")
      }.toString()
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "刪除失敗")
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
