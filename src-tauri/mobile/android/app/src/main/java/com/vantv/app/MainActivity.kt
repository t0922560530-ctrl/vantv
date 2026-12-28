package com.vantv.app

import android.app.Activity
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.core.content.FileProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.nio.ByteBuffer
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors

class MainActivity : TauriActivity() {
  private var activeWebView: WebView? = null
  private var lastBackPressMs: Long = 0L
  private var localServer: LocalVideoHttpServer? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    // Enable edge-to-edge display
    WindowCompat.setDecorFitsSystemWindows(window, false)

    val controller = WindowInsetsControllerCompat(window, window.decorView)
    controller.hide(WindowInsetsCompat.Type.systemBars())
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE

    // Smart Android Back button: close modal / offline player / exit fullscreen / navigate back before exiting app
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = activeWebView
        if (wv == null) {
          finish()
          return
        }
        wv.evaluateJavascript(
          """
          (function() {
            try {
              if (document.fullscreenElement && document.exitFullscreen) {
                document.exitFullscreen().catch(function(){});
                return 'handled';
              }
              if (window.VantvApp && typeof window.VantvApp.handleHardwareBack === 'function') {
                if (window.VantvApp.handleHardwareBack()) return 'handled';
              }
              if (typeof goBack === 'function' && window.location.pathname.indexOf('player.html') !== -1) {
                goBack();
                return 'handled';
              }
              var modal = document.getElementById('modal');
              if (modal && !modal.classList.contains('hidden')) {
                if (typeof closeModal === 'function') closeModal();
                else modal.classList.add('hidden');
                return 'handled';
              }
              return 'root';
            } catch (e) {
              return 'root';
            }
          })();
          """.trimIndent()
        ) { result ->
          val cleaned = result?.trim('"') ?: "root"
          if (cleaned != "handled") {
            val now = System.currentTimeMillis()
            if (now - lastBackPressMs < 2000L) {
              finish()
            } else {
              lastBackPressMs = now
              Toast.makeText(this@MainActivity, "再按一次返回鍵退出 VANTV", Toast.LENGTH_SHORT).show()
            }
          }
        }
      }
    })
  }

  override fun onDestroy() {
    localServer?.stop()
    localServer = null
    super.onDestroy()
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    activeWebView = webView
    if (localServer == null) {
      localServer = LocalVideoHttpServer(this).also { it.start() }
    }
    webView.addJavascriptInterface(AndroidDownloadBridge(this, localServer!!), "AndroidBridge")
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

/**
 * Minimal loopback-only HTTP 1.1 Range server (127.0.0.1) so Android WebView <video>
 * can natively stream and seek downloaded MediaStore / local MP4 files right inside VANTV.
 */
class LocalVideoHttpServer(private val context: Context) {
  data class Entry(val target: String, val mimeType: String, val isContentUri: Boolean)

  private val token: String = UUID.randomUUID().toString().replace("-", "")
  private val entries = ConcurrentHashMap<String, Entry>()
  private val executor = Executors.newCachedThreadPool()
  @Volatile private var running = false
  private var serverSocket: ServerSocket? = null
  @Volatile var port: Int = 0
    private set

  fun start() {
    if (running) return
    try {
      val ss = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
      serverSocket = ss
      port = ss.localPort
      running = true
      executor.execute {
        while (running) {
          try {
            val client = ss.accept()
            executor.execute { handleClient(client) }
          } catch (_: Exception) {
            if (!running) break
          }
        }
      }
    } catch (_: Exception) {
      running = false
    }
  }

  fun stop() {
    running = false
    try { serverSocket?.close() } catch (_: Exception) {}
    serverSocket = null
    executor.shutdownNow()
  }

  fun registerAndGetUrl(target: String, mimeType: String, isContentUri: Boolean): String {
    if (!running || port == 0) start()
    val key = sha256Short("$target|$isContentUri")
    entries[key] = Entry(target, mimeType.ifBlank { "video/mp4" }, isContentUri)
    return "http://127.0.0.1:$port/video?token=$token&id=$key"
  }

  private fun sha256Short(input: String): String {
    val md = MessageDigest.getInstance("SHA-256")
    return md.digest(input.toByteArray()).take(16).joinToString("") { "%02x".format(it) }
  }

  private fun handleClient(socket: Socket) {
    socket.use { sock ->
      sock.soTimeout = 15000
      val reader = BufferedReader(InputStreamReader(sock.getInputStream()))
      val out = sock.getOutputStream()

      val requestLine = reader.readLine() ?: return
      val parts = requestLine.split(" ")
      if (parts.size < 2) {
        sendSimple(out, 400, "Bad Request")
        return
      }
      val method = parts[0].uppercase(Locale.ROOT)
      val fullPath = parts[1]

      var rangeHeader: String? = null
      while (true) {
        val line = reader.readLine() ?: break
        if (line.isEmpty()) break
        val idx = line.indexOf(':')
        if (idx > 0) {
          val k = line.substring(0, idx).trim().lowercase(Locale.ROOT)
          val v = line.substring(idx + 1).trim()
          if (k == "range") rangeHeader = v
        }
      }

      val query = fullPath.substringAfter('?', "")
      val params = mutableMapOf<String, String>()
      for (pair in query.split('&')) {
        val eq = pair.indexOf('=')
        if (eq > 0) {
          val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
          val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
          params[k] = v
        }
      }

      if (params["token"] != token) {
        sendSimple(out, 403, "Forbidden")
        return
      }
      val id = params["id"] ?: ""
      val entry = entries[id]
      if (entry == null) {
        sendSimple(out, 404, "Not Found")
        return
      }

      if (method == "OPTIONS") {
        val hdr = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nConnection: close\r\n\r\n"
        out.write(hdr.toByteArray())
        out.flush()
        return
      }

      var pfd: ParcelFileDescriptor? = null
      try {
        val fis: FileInputStream
        var totalLen: Long
        if (entry.isContentUri) {
          val parsedUri = Uri.parse(entry.target)
          pfd = context.contentResolver.openFileDescriptor(parsedUri, "r")
          if (pfd == null) {
            sendSimple(out, 404, "File Not Found")
            return
          }
          totalLen = pfd.statSize
          fis = FileInputStream(pfd.fileDescriptor)
          if (totalLen <= 0L) {
            totalLen = try { fis.channel.size() } catch (_: Exception) { -1L }
          }
          if (totalLen <= 0L) {
            totalLen = queryContentSize(parsedUri)
          }
        } else {
          val file = File(entry.target)
          if (!file.exists() || !file.isFile) {
            sendSimple(out, 404, "File Not Found")
            return
          }
          totalLen = file.length()
          fis = FileInputStream(file)
        }

        fis.use { stream ->
          if (totalLen <= 0L) {
            sendSimple(out, 404, "Empty File")
            return
          }

          var start = 0L
          var end = totalLen - 1L
          var partial = false

          if (!rangeHeader.isNullOrBlank() && rangeHeader.startsWith("bytes=")) {
            val spec = rangeHeader.removePrefix("bytes=").substringBefore(',').trim()
            val dash = spec.indexOf('-')
            if (dash >= 0) {
              val sStr = spec.substring(0, dash).trim()
              val eStr = spec.substring(dash + 1).trim()
              if (sStr.isEmpty() && eStr.isNotEmpty()) {
                val suffix = eStr.toLongOrNull() ?: 0L
                start = (totalLen - suffix).coerceAtLeast(0L)
                partial = true
              } else if (sStr.isNotEmpty()) {
                start = sStr.toLongOrNull() ?: 0L
                if (eStr.isNotEmpty()) {
                  end = (eStr.toLongOrNull() ?: (totalLen - 1L)).coerceAtMost(totalLen - 1L)
                }
                partial = true
              }
            }
          }

          if (start >= totalLen || start > end) {
            val hdr = "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */$totalLen\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
            out.write(hdr.toByteArray())
            out.flush()
            return
          }

          val contentLen = end - start + 1L
          val sb = StringBuilder()
          if (partial) {
            sb.append("HTTP/1.1 206 Partial Content\r\n")
            sb.append("Content-Range: bytes $start-$end/$totalLen\r\n")
          } else {
            sb.append("HTTP/1.1 200 OK\r\n")
          }
          sb.append("Content-Type: ${entry.mimeType}\r\n")
          sb.append("Accept-Ranges: bytes\r\n")
          sb.append("Content-Length: $contentLen\r\n")
          sb.append("Access-Control-Allow-Origin: *\r\n")
          sb.append("Cache-Control: no-store\r\n")
          sb.append("Connection: close\r\n\r\n")
          out.write(sb.toString().toByteArray())

          if (method == "HEAD") {
            out.flush()
            return
          }

          if (start > 0L) {
            try {
              stream.channel.position(start)
            } catch (_: Exception) {
              var toSkip = start
              while (toSkip > 0L) {
                val skipped = stream.skip(toSkip)
                if (skipped <= 0L) break
                toSkip -= skipped
              }
            }
          }
          val buf = ByteArray(64 * 1024)
          var remaining = contentLen
          while (remaining > 0L) {
            val toRead = minOf(buf.size.toLong(), remaining).toInt()
            val n = stream.read(buf, 0, toRead)
            if (n <= 0) break
            out.write(buf, 0, n)
            remaining -= n.toLong()
          }
          out.flush()
        }
      } catch (_: Exception) {
        // Client closed connection during seek/scrub - normal
      } finally {
        try { pfd?.close() } catch (_: Exception) {}
      }
    }
  }

  private fun queryContentSize(uri: Uri): Long {
    return try {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (c.moveToFirst()) {
          val idx = c.getColumnIndex(OpenableColumns.SIZE)
          if (idx >= 0 && !c.isNull(idx)) c.getLong(idx) else -1L
        } else -1L
      } ?: -1L
    } catch (_: Exception) {
      -1L
    }
  }

  private fun sendSimple(out: OutputStream, code: Int, msg: String) {
    val body = msg.toByteArray()
    val hdr = "HTTP/1.1 $code $msg\r\nContent-Length: ${body.size}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
    try {
      out.write(hdr.toByteArray())
      out.write(body)
      out.flush()
    } catch (_: Exception) {}
  }
}

/**
 * Lossless MPEG-2 TS -> MP4 remuxer using Android's built-in MediaExtractor + MediaMuxer.
 * Makes downloaded HLS videos universally playable inside VANTV's built-in HTML5 player AND stock Gallery.
 */
object TsToMp4Remuxer {
  private val supportedMimes = setOf(
    "video/avc",
    "video/hevc",
    "video/mp4v-es",
    "audio/mp4a-latm",
    "audio/mpeg",
    "audio/ac3",
    "audio/eac3"
  )

  fun remuxFile(srcFile: File, dstFile: File): Boolean {
    val extractor = MediaExtractor()
    var muxer: MediaMuxer? = null
    return try {
      extractor.setDataSource(srcFile.absolutePath)
      runRemux(extractor, dstFile)
    } catch (_: Exception) {
      dstFile.delete()
      false
    } finally {
      try { extractor.release() } catch (_: Exception) {}
      try { muxer?.release() } catch (_: Exception) {}
    }
  }

  fun remuxContentUri(context: Context, uri: Uri, dstFile: File): Boolean {
    val extractor = MediaExtractor()
    return try {
      extractor.setDataSource(context, uri, null)
      runRemux(extractor, dstFile)
    } catch (_: Exception) {
      dstFile.delete()
      false
    } finally {
      try { extractor.release() } catch (_: Exception) {}
    }
  }

  private fun runRemux(extractor: MediaExtractor, dstFile: File): Boolean {
    if (dstFile.exists()) dstFile.delete()
    dstFile.parentFile?.mkdirs()

    var muxer: MediaMuxer? = null
    var muxerStarted = false
    try {
      muxer = MediaMuxer(dstFile.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      val trackMap = HashMap<Int, Int>()
      var maxBufSize = 2 * 1024 * 1024
      var hasVideo = false

      for (i in 0 until extractor.trackCount) {
        val format = extractor.getTrackFormat(i)
        val mime = format.getString(MediaFormat.KEY_MIME)?.lowercase(Locale.ROOT) ?: continue
        if (mime !in supportedMimes) continue
        try {
          val dstTrack = muxer.addTrack(format)
          trackMap[i] = dstTrack
          extractor.selectTrack(i)
          if (mime.startsWith("video/")) hasVideo = true
          if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
            val sz = format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE)
            if (sz > maxBufSize && sz <= 16 * 1024 * 1024) maxBufSize = sz
          }
        } catch (_: Exception) {
          // Skip incompatible track cleanly
        }
      }

      if (!hasVideo || trackMap.isEmpty()) {
        dstFile.delete()
        return false
      }

      muxer.start()
      muxerStarted = true

      val buffer = ByteBuffer.allocate(maxBufSize)
      val bufferInfo = MediaCodec.BufferInfo()
      val lastPtsPerTrack = HashMap<Int, Long>()
      var basePtsUs: Long? = null
      var writtenSamples = 0

      while (true) {
        val srcTrack = extractor.sampleTrackIndex
        if (srcTrack < 0) break
        val dstTrack = trackMap[srcTrack]
        if (dstTrack == null) {
          extractor.advance()
          continue
        }

        buffer.clear()
        val sampleSize = extractor.readSampleData(buffer, 0)
        if (sampleSize < 0) break

        val rawPts = extractor.sampleTime
        if (rawPts < 0L) {
          extractor.advance()
          continue
        }
        if (basePtsUs == null) basePtsUs = rawPts
        var normPts = (rawPts - basePtsUs).coerceAtLeast(0L)
        val prevPts = lastPtsPerTrack[dstTrack]
        if (prevPts != null && normPts <= prevPts) {
          normPts = prevPts + 1L
        }
        lastPtsPerTrack[dstTrack] = normPts

        bufferInfo.offset = 0
        bufferInfo.size = sampleSize
        bufferInfo.presentationTimeUs = normPts
        bufferInfo.flags = if ((extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
          MediaCodec.BUFFER_FLAG_KEY_FRAME
        } else {
          0
        }

        muxer.writeSampleData(dstTrack, buffer, bufferInfo)
        writtenSamples++
        extractor.advance()
      }

      if (writtenSamples == 0) {
        dstFile.delete()
        return false
      }

      muxer.stop()
      muxerStarted = false
      return dstFile.exists() && dstFile.length() > 1024L
    } catch (_: Exception) {
      if (muxerStarted) {
        try { muxer?.stop() } catch (_: Exception) {}
      }
      dstFile.delete()
      return false
    } finally {
      try { muxer?.release() } catch (_: Exception) {}
    }
  }
}

class AndroidDownloadBridge(
  private val activity: Activity,
  private val localServer: LocalVideoHttpServer
) {

  private val videoExtensions = setOf("ts", "mp4", "mkv", "webm", "mov", "m4v", "flv", "avi", "3gp")
  private val directPlayableExts = setOf("mp4", "m4v", "webm", "mov", "3gp")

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
  fun setScreenOrientation(mode: String): Boolean {
    return try {
      activity.runOnUiThread {
        activity.requestedOrientation = when (mode.lowercase(Locale.ROOT)) {
          "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
          "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
          else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
      }
      true
    } catch (_: Exception) {
      false
    }
  }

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

  private fun isAppOwnedPath(file: File): Boolean {
    return try {
      val srcCanonical = file.canonicalPath
      val roots = mutableListOf<String>()
      listOfNotNull(
        activity.cacheDir,
        activity.externalCacheDir,
        activity.filesDir,
        activity.getExternalFilesDir(null),
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) activity.dataDir else null
      ).forEach { dir ->
        try { roots.add(dir.canonicalPath) } catch (_: Exception) {}
      }
      try {
        activity.externalCacheDirs?.filterNotNull()?.forEach { roots.add(it.canonicalPath) }
      } catch (_: Exception) {}
      try {
        activity.getExternalFilesDirs(null)?.filterNotNull()?.forEach { roots.add(it.canonicalPath) }
      } catch (_: Exception) {}

      if (roots.any { root -> srcCanonical == root || srcCanonical.startsWith("$root/") }) {
        return true
      }
      srcCanonical.contains("/${activity.packageName}/")
    } catch (_: Exception) {
      false
    }
  }

  @JavascriptInterface
  fun saveLocalFileToMediaStore(
    sourcePath: String,
    fileName: String,
    mimeType: String,
    targetType: String
  ): String {
    var remuxedTemp: File? = null
    return try {
      val srcFile = File(sourcePath)
      if (!srcFile.exists() || !srcFile.isFile) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "暫存下載檔案不存在")
        }.toString()
      }
      if (!isAppOwnedPath(srcFile)) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "無效的暫存檔案路徑 (${srcFile.parent})")
        }.toString()
      }

      var safeName = sanitizeFileName(fileName)
      var effectiveMime = mimeType.ifBlank { "application/octet-stream" }
      var fileToSave = srcFile

      // Automatically remux MPEG-2 TS -> universal MP4 so videos play natively inside VANTV & Gallery
      val isTs = safeName.lowercase(Locale.ROOT).endsWith(".ts") || effectiveMime.equals("video/mp2t", ignoreCase = true)
      if (isTs && !targetType.equals("pictures", ignoreCase = true)) {
        val remuxDir = File(activity.cacheDir, "remux_tmp").apply { mkdirs() }
        val candidateMp4 = File(remuxDir, "${System.currentTimeMillis()}_${srcFile.nameWithoutExtension}.mp4")
        if (TsToMp4Remuxer.remuxFile(srcFile, candidateMp4)) {
          remuxedTemp = candidateMp4
          fileToSave = candidateMp4
          safeName = if (safeName.lowercase(Locale.ROOT).endsWith(".ts")) {
            safeName.dropLast(3) + ".mp4"
          } else {
            "$safeName.mp4"
          }
          effectiveMime = "video/mp4"
        }
      }

      val fileSize = fileToSave.length()
      val result = try {
        FileInputStream(fileToSave).use { input ->
          saveStreamToStorage(input, safeName, effectiveMime, targetType)
        }
      } catch (_: Exception) {
        // Fallback to app-specific external downloads folder if MediaStore rejects on a specific OEM ROM
        val envDir = if (targetType.equals("pictures", ignoreCase = true)) Environment.DIRECTORY_PICTURES else Environment.DIRECTORY_DOWNLOADS
        val fallbackDir = File(activity.getExternalFilesDir(envDir) ?: activity.filesDir, "vantv").apply { mkdirs() }
        val destFile = ensureUniqueFile(fallbackDir, safeName)
        FileInputStream(fileToSave).use { input ->
          FileOutputStream(destFile).use { out ->
            val buf = ByteArray(64 * 1024)
            while (true) {
              val n = input.read(buf)
              if (n == -1) break
              out.write(buf, 0, n)
            }
            out.flush()
          }
        }
        Pair(destFile.absolutePath, Uri.fromFile(destFile).toString())
      }

      // Clean up cache temp files after successful transfer
      srcFile.delete()
      remuxedTemp?.delete()

      JSONObject().apply {
        put("ok", true)
        put("path", result.first)
        put("uri", result.second)
        put("fileName", safeName)
        put("mimeType", effectiveMime)
        put("size", fileSize)
      }.toString()
    } catch (e: Exception) {
      remuxedTemp?.delete()
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "儲存至系統下載目錄失敗")
      }.toString()
    }
  }

  @JavascriptInterface
  fun getPlayableOfflineUrl(uriOrPath: String, mimeType: String, fileName: String): String {
    return try {
      val trimmed = uriOrPath.trim()
      if (trimmed.isEmpty()) {
        return JSONObject().apply {
          put("ok", false)
          put("error", "無效的影片路徑")
        }.toString()
      }

      val ext = fileName.substringAfterLast('.', "").lowercase(Locale.ROOT)
      val isContent = trimmed.startsWith("content://")
      val effectiveMime = guessVideoMime(fileName, mimeType)

      if (ext in directPlayableExts || effectiveMime == "video/mp4" || effectiveMime == "video/webm") {
        val target = if (!isContent && trimmed.startsWith("file://")) Uri.parse(trimmed).path ?: trimmed else trimmed
        val streamUrl = localServer.registerAndGetUrl(target, effectiveMime, isContent)
        return JSONObject().apply {
          put("ok", true)
          put("url", streamUrl)
          put("mimeType", effectiveMime)
        }.toString()
      }

      // Legacy .ts (or non-mp4) file: lossless remux to cache MP4 once so it plays smoothly inside VANTV!
      val cacheDir = File(activity.cacheDir, "offline_play").apply { mkdirs() }
      val md = MessageDigest.getInstance("SHA-256")
      val hash = md.digest(trimmed.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
      val cachedMp4 = File(cacheDir, "$hash.mp4")

      // Keep offline_play cache bounded (max 4 cached remuxes)
      val existing = cacheDir.listFiles()?.sortedByDescending { it.lastModified() } ?: emptyList()
      if (existing.size > 4) {
        existing.drop(4).forEach { if (it.absolutePath != cachedMp4.absolutePath) it.delete() }
      }

      val ready = if (cachedMp4.exists() && cachedMp4.length() > 1024L) {
        true
      } else if (isContent) {
        TsToMp4Remuxer.remuxContentUri(activity, Uri.parse(trimmed), cachedMp4)
      } else {
        val rawPath = if (trimmed.startsWith("file://")) Uri.parse(trimmed).path ?: trimmed else trimmed
        TsToMp4Remuxer.remuxFile(File(rawPath), cachedMp4)
      }

      if (ready) {
        val streamUrl = localServer.registerAndGetUrl(cachedMp4.absolutePath, "video/mp4", false)
        JSONObject().apply {
          put("ok", true)
          put("url", streamUrl)
          put("mimeType", "video/mp4")
          put("remuxed", true)
        }.toString()
      } else {
        JSONObject().apply {
          put("ok", false)
          put("error", "此影片格式不支援內建直接播放，請點「外開」使用系統播放器")
        }.toString()
      }
    } catch (e: Exception) {
      JSONObject().apply {
        put("ok", false)
        put("error", e.message ?: "無法準備離線播放")
      }.toString()
    }
  }

  private fun queryMediaStoreCollection(
    collection: Uri,
    outList: MutableList<JSONObject>,
    seenKeys: MutableSet<String>
  ) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    try {
      val resolver = activity.contentResolver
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
      val selection = "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ? AND (${MediaStore.MediaColumns.IS_PENDING} = 0 OR ${MediaStore.MediaColumns.IS_PENDING} IS NULL)"
      val selectionArgs = arrayOf("%vantv%")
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

          val dedupKey = "${name.lowercase(Locale.ROOT)}|$size"
          if (!seenKeys.add(dedupKey)) continue

          val modSec = cursor.getLong(modCol)
          val addSec = cursor.getLong(addCol)
          val modifiedMs = (if (modSec > 0) modSec else addSec) * 1000L
          val relPath = (cursor.getString(relCol) ?: "${Environment.DIRECTORY_DOWNLOADS}/vantv/").trimEnd('/')
          val contentUri = ContentUris.withAppendedId(collection, id).toString()

          outList.add(JSONObject().apply {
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
    } catch (_: Exception) {
      // Ignore collection query errors on specific OEM ROMs
    }
  }

  @JavascriptInterface
  fun listDownloadedVideos(): String {
    return try {
      val items = mutableListOf<JSONObject>()
      val seenKeys = mutableSetOf<String>()

      // 1. Query MediaStore.Downloads & MediaStore.Video (Android 10+)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        queryMediaStoreCollection(MediaStore.Downloads.EXTERNAL_CONTENT_URI, items, seenKeys)
        queryMediaStoreCollection(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, items, seenKeys)
      }

      // 2. Also scan app-private & public Download/vantv directories (catches fallback & Android <= 9)
      val dirs = mutableListOf<File>()
      val seenDirs = mutableSetOf<String>()
      fun addDirIfValid(d: File?) {
        if (d != null && d.exists() && d.isDirectory) {
          val c = try { d.canonicalPath } catch (_: Exception) { d.absolutePath }
          if (seenDirs.add(c)) dirs.add(d)
        }
      }
      addDirIfValid(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.let { File(it, "vantv") })
      addDirIfValid(File(activity.filesDir, "vantv"))
      @Suppress("DEPRECATION")
      addDirIfValid(File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "vantv"))

      val files = dirs.flatMap { it.listFiles()?.toList() ?: emptyList() }
        .filter { it.isFile && it.length() > 0L && isVideoFile(it.name, null) }
        .sortedByDescending { it.lastModified() }

      for (file in files) {
        val dedupKey = "${file.name.lowercase(Locale.ROOT)}|${file.length()}"
        if (!seenKeys.add(dedupKey)) continue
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

      items.sortByDescending { it.optLong("modifiedMs", 0L) }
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
          activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)?.let { File(it, "vantv").canonicalPath },
          File(activity.filesDir, "vantv").canonicalPath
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
        ?: throw IllegalStateException("無法在系統儲存空間中建立檔案")

      try {
        resolver.openOutputStream(uri)?.use { out ->
          val buffer = ByteArray(64 * 1024)
          while (true) {
            val read = input.read(buffer)
            if (read == -1) break
            out.write(buffer, 0, read)
          }
          out.flush()
        } ?: throw IllegalStateException("無法開啟系統儲存輸出串流")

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
