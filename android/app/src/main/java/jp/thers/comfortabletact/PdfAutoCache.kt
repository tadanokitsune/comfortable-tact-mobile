package jp.thers.comfortabletact

import android.content.Context
import android.webkit.CookieManager
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * PDF ビューアで開いた講義資料を「☆お気に入りオフライン保存」とは別枠で自動一時キャッシュするストア。
 *
 * - 上限 100MB で古い順に自動削除（LRU）。
 * - 同じ URL を再度開く際は軽い HEAD リクエストで ETag / Last-Modified / Content-Length のみ確認し、
 *   変更がなければ本体をダウンロードせずローカルから 0 秒で表示します。
 */
object PdfAutoCache {

    private const val PREFS_NAME = "ctm_pdf_auto_cache_prefs"
    private const val DIR_NAME = "pdf_auto_cache"
    private const val MAX_CACHE_BYTES = 100L * 1024L * 1024L // 100MB

    data class PdfFetchResult(
        val file: File?,
        val fromCache: Boolean,
        val isTemporary: Boolean
    )

    private fun cacheDir(context: Context): File {
        return File(context.cacheDir, DIR_NAME).apply { mkdirs() }
    }

    private fun hashUrl(url: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(url.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    private data class RemoteMeta(
        val etag: String,
        val lastModified: String,
        val contentLength: Long
    )

    fun getOrFetchPdf(context: Context, startUrl: String, userAgent: String): PdfFetchResult {
        val enabled = StaticAssetCache.isEnabled(context)
        val dir = cacheDir(context)
        val key = hashUrl(startUrl)
        val cachedFile = File(dir, "$key.pdf")
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

        // 1. 省データキャッシュが有効かつ既存キャッシュがある場合、HEAD で差分チェック
        if (enabled && cachedFile.exists() && cachedFile.length() > 4L) {
            val savedRaw = prefs.getString(key, null)
            val savedJson = try { if (savedRaw != null) JSONObject(savedRaw) else null } catch (_: Exception) { null }
            val savedEtag = savedJson?.optString("etag", "") ?: ""
            val savedLastMod = savedJson?.optString("lastModified", "") ?: ""
            val savedLen = savedJson?.optLong("contentLength", -1L) ?: -1L

            val remote = fetchHeadMeta(startUrl, userAgent)
            val unchanged = when {
                remote == null -> true // オフラインや HEAD タイムアウト時は既存キャッシュをそのまま表示
                savedEtag.isNotEmpty() && remote.etag.isNotEmpty() -> savedEtag == remote.etag
                savedLastMod.isNotEmpty() && remote.lastModified.isNotEmpty() -> savedLastMod == remote.lastModified
                savedLen > 0L && remote.contentLength > 0L -> savedLen == remote.contentLength
                else -> true
            }
            if (unchanged) {
                cachedFile.setLastModified(System.currentTimeMillis())
                return PdfFetchResult(file = cachedFile, fromCache = true, isTemporary = false)
            }
        }

        // 2. 新規取得または差し替え検知時 → ダウンロード
        val destFile = if (enabled) {
            File(dir, "${key}_${Thread.currentThread().id}_${System.nanoTime()}.tmp")
        } else {
            val previewDir = File(context.cacheDir, "pdf_preview").apply { mkdirs() }
            File(previewDir, "preview_${System.currentTimeMillis()}.pdf")
        }

        val meta = downloadWithRedirect(startUrl, userAgent, destFile)
        if (meta != null && isValidPdfFile(destFile)) {
            if (enabled) {
                if (cachedFile.exists()) cachedFile.delete()
                if (!destFile.renameTo(cachedFile)) {
                    destFile.copyTo(cachedFile, overwrite = true)
                    destFile.delete()
                }
                cachedFile.setLastModified(System.currentTimeMillis())
                val obj = JSONObject().apply {
                    put("etag", meta.etag)
                    put("lastModified", meta.lastModified)
                    put("contentLength", if (meta.contentLength > 0L) meta.contentLength else cachedFile.length())
                }
                prefs.edit().putString(key, obj.toString()).apply()
                trimCacheIfNeeded(dir, prefs)
                return PdfFetchResult(file = cachedFile, fromCache = false, isTemporary = false)
            }
            return PdfFetchResult(file = destFile, fromCache = false, isTemporary = true)
        }

        try { destFile.delete() } catch (_: Exception) {}

        // ダウンロード失敗時でも既存キャッシュがあればフォールバックで開く
        if (cachedFile.exists() && cachedFile.length() > 4L) {
            return PdfFetchResult(file = cachedFile, fromCache = true, isTemporary = false)
        }
        return PdfFetchResult(file = null, fromCache = false, isTemporary = true)
    }

    private fun fetchHeadMeta(startUrl: String, userAgent: String): RemoteMeta? {
        var currentUrl = startUrl
        val cookieManager = CookieManager.getInstance()
        return try {
            for (i in 0 until 6) {
                val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "HEAD"
                    connectTimeout = 5_000
                    readTimeout = 6_000
                    instanceFollowRedirects = false
                    val cookie = cookieManager.getCookie(currentUrl)
                    if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                    if (userAgent.isNotEmpty()) setRequestProperty("User-Agent", userAgent)
                }
                try {
                    val code = conn.responseCode
                    if (code in 300..399) {
                        val loc = conn.getHeaderField("Location") ?: return null
                        currentUrl = URL(URL(currentUrl), loc).toString()
                        continue
                    }
                    if (code != HttpURLConnection.HTTP_OK) return null
                    val respContentType = conn.contentType?.lowercase() ?: ""
                    if (respContentType.contains("text/html")) return null
                    val etag = conn.getHeaderField("ETag") ?: ""
                    val lastMod = conn.getHeaderField("Last-Modified") ?: ""
                    val len = conn.contentLengthLong
                    return RemoteMeta(etag, lastMod, len)
                } finally {
                    conn.disconnect()
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun downloadWithRedirect(startUrl: String, userAgent: String, destFile: File): RemoteMeta? {
        var currentUrl = startUrl
        val cookieManager = CookieManager.getInstance()
        return try {
            for (i in 0 until 8) {
                val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    instanceFollowRedirects = false
                    val cookie = cookieManager.getCookie(currentUrl)
                    if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                    if (userAgent.isNotEmpty()) setRequestProperty("User-Agent", userAgent)
                }
                try {
                    val code = conn.responseCode
                    if (code in 300..399) {
                        val loc = conn.getHeaderField("Location") ?: return null
                        currentUrl = URL(URL(currentUrl), loc).toString()
                        continue
                    }
                    if (code != HttpURLConnection.HTTP_OK) return null
                    val respContentType = conn.contentType?.lowercase() ?: ""
                    if (respContentType.contains("text/html")) return null
                    val etag = conn.getHeaderField("ETag") ?: ""
                    val lastMod = conn.getHeaderField("Last-Modified") ?: ""
                    val len = conn.contentLengthLong
                    conn.inputStream.use { inp ->
                        FileOutputStream(destFile).use { out ->
                            inp.copyTo(out, bufferSize = 16 * 1024)
                        }
                    }
                    return RemoteMeta(etag, lastMod, len)
                } finally {
                    conn.disconnect()
                }
            }
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun isValidPdfFile(file: File): Boolean {
        if (!file.exists() || file.length() < 5L) return false
        return try {
            val header = ByteArray(4)
            file.inputStream().use { it.read(header) }
            header[0] == '%'.code.toByte() &&
                header[1] == 'P'.code.toByte() &&
                header[2] == 'D'.code.toByte() &&
                header[3] == 'F'.code.toByte()
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    private fun trimCacheIfNeeded(dir: File, prefs: android.content.SharedPreferences) {
        val now = System.currentTimeMillis()
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".tmp") && now - f.lastModified() > 10L * 60L * 1000L) {
                f.delete()
            }
        }
        val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".pdf") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= MAX_CACHE_BYTES) return
        val editor = prefs.edit()
        val sorted = files.sortedBy { it.lastModified() }
        for (f in sorted) {
            if (total <= (MAX_CACHE_BYTES * 8L / 10L)) break
            val len = f.length()
            val key = f.name.removeSuffix(".pdf")
            if (f.delete()) {
                total -= len
                editor.remove(key)
            }
        }
        editor.apply()
    }

    fun getCacheSizeBytes(context: Context): Long {
        val dir = File(context.cacheDir, DIR_NAME)
        if (!dir.exists()) return 0L
        return dir.listFiles()?.filter { it.isFile }?.sumOf { it.length() } ?: 0L
    }

    @Synchronized
    fun clearCache(context: Context) {
        val dir = File(context.cacheDir, DIR_NAME)
        if (dir.exists()) {
            dir.listFiles()?.forEach { it.delete() }
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
