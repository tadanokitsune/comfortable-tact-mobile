package jp.thers.comfortabletact

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * TACT の /library/ 配下の共通静的ファイル（CSS / JS / アイコンフォント / 画像）を
 * 自動でローカルキャッシュし、2回目以降の通信量とページ読み込み時間を大幅削減するキャッシュ層。
 *
 * - URL（?version=... 等のクエリ文字列含む）のハッシュをキーにするため、
 *   TACT 側のアップデート時に古いキャッシュが残って画面が崩れる心配がありません。
 * - 上限 50MB・有効期限 14 日で古いファイルから自動掃除します。
 */
object StaticAssetCache {

    private const val PREFS_NAME = "ctm_data_saver_prefs"
    private const val KEY_ENABLED = "data_saver_cache_enabled"
    private const val DIR_NAME = "tact_static_cache"
    private const val TACT_HOST = "tact.ac.thers.ac.jp"
    private const val MAX_CACHE_BYTES = 80L * 1024L * 1024L // 80MB
    private const val EXPIRE_MS = 14L * 24L * 60L * 60L * 1000L // 14日

    private val EXCLUDED_PATH_PREFIXES = listOf(
        "/direct/",
        "/access/",
        "/webdav/"
    )

    private val FULL_STATIC_DIRS = listOf(
        "/library/",
        "/webcomponents/",
        "/portal/styles/",
        "/portal/scripts/"
    )

    // 全パスで安全にキャッシュできるコード・スタイル・フォント拡張子
    private val CODE_AND_FONT_EXTENSIONS = setOf(
        "css", "js", "woff", "woff2", "ttf", "otf", "eot"
    )

    // /library/ 等の共通UIディレクトリ内でのみキャッシュする画像拡張子（小テスト問題画像等を誤キャッシュしないため）
    private val UI_IMAGE_EXTENSIONS = setOf(
        "svg", "png", "gif", "jpg", "jpeg", "webp", "ico"
    )

    fun isEnabled(context: Context): Boolean {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_ENABLED, true)
    }

    fun setEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_ENABLED, enabled)
            .apply()
    }

    private fun cacheDir(context: Context): File {
        return File(context.cacheDir, DIR_NAME).apply { mkdirs() }
    }

    private fun shouldCache(request: WebResourceRequest): Boolean {
        if (request.isForMainFrame) return false
        val uri = request.url ?: return false
        val host = uri.host?.lowercase() ?: return false
        if (host != TACT_HOST) return false
        val path = uri.path ?: return false
        // API や講義資料・提出ファイル系は静的アセットキャッシュの対象外
        if (EXCLUDED_PATH_PREFIXES.any { path.startsWith(it, ignoreCase = true) }) {
            return false
        }
        val ext = path.substringAfterLast('.', "").lowercase()
        if (ext in CODE_AND_FONT_EXTENSIONS) return true
        if (ext in UI_IMAGE_EXTENSIONS && FULL_STATIC_DIRS.any { path.startsWith(it, ignoreCase = true) }) {
            return true
        }
        return false
    }

    private fun guessMimeType(path: String): String {
        return when (path.substringAfterLast('.', "").lowercase()) {
            "css" -> "text/css"
            "js" -> "application/javascript"
            "woff2" -> "font/woff2"
            "woff" -> "font/woff"
            "ttf" -> "font/ttf"
            "otf" -> "font/otf"
            "eot" -> "application/vnd.ms-fontobject"
            "svg" -> "image/svg+xml"
            "png" -> "image/png"
            "gif" -> "image/gif"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "ico" -> "image/x-icon"
            else -> "application/octet-stream"
        }
    }

    private fun isTextMime(mime: String): Boolean {
        return mime.startsWith("text/") || mime == "application/javascript" || mime == "image/svg+xml"
    }

    private fun sha256(input: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    fun interceptOrFetch(context: Context, request: WebResourceRequest?): WebResourceResponse? {
        if (request == null || !isEnabled(context)) return null
        if (!request.method.equals("GET", ignoreCase = true)) return null
        if (!shouldCache(request)) return null
        val uri = request.url ?: return null

        val urlStr = uri.toString()
        val path = uri.path ?: ""
        val mime = guessMimeType(path)
        val encoding = if (isTextMime(mime)) "UTF-8" else null
        val key = sha256(urlStr)
        val dir = cacheDir(context)
        val cachedFile = File(dir, "$key.bin")
        val now = System.currentTimeMillis()

        // 1. 有効なキャッシュがあれば通信ゼロで即返却
        if (cachedFile.exists() && cachedFile.length() > 0L && (now - cachedFile.lastModified() < EXPIRE_MS)) {
            cachedFile.setLastModified(now)
            return buildResponse(cachedFile, mime, encoding)
        }

        // 2. キャッシュミス時は取得してローカル保存（スレッド間で一時ファイル名が衝突しないように分離）
        var conn: HttpURLConnection? = null
        val tmpFile = File(dir, "${key}_${Thread.currentThread().id}_${System.nanoTime()}.tmp")
        return try {
            conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 10_000
                readTimeout = 15_000
                instanceFollowRedirects = true
                val cookie = CookieManager.getInstance().getCookie(urlStr)
                if (!cookie.isNullOrEmpty()) {
                    setRequestProperty("Cookie", cookie)
                }
                request.requestHeaders?.get("User-Agent")?.let {
                    setRequestProperty("User-Agent", it)
                }
            }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                return null
            }
            // セッション切れによるログイン画面 HTML やエラーページを誤って CSS/JS としてキャッシュしない
            val respContentType = conn.contentType?.lowercase() ?: ""
            if (respContentType.contains("text/html")) {
                return null
            }
            conn.inputStream.use { inp ->
                FileOutputStream(tmpFile).use { out ->
                    inp.copyTo(out, bufferSize = 16 * 1024)
                }
            }
            if (tmpFile.exists() && tmpFile.length() > 0L) {
                if (cachedFile.exists()) cachedFile.delete()
                if (!tmpFile.renameTo(cachedFile)) {
                    tmpFile.copyTo(cachedFile, overwrite = true)
                    tmpFile.delete()
                }
                cachedFile.setLastModified(now)
                trimCacheIfNeeded(dir)
                buildResponse(cachedFile, mime, encoding)
            } else {
                tmpFile.delete()
                null
            }
        } catch (_: Exception) {
            try { tmpFile.delete() } catch (_: Exception) {}
            // オフライン等で取得に失敗した場合でも、期限切れキャッシュが残っていれば延命して返す
            if (cachedFile.exists() && cachedFile.length() > 0L) {
                buildResponse(cachedFile, mime, encoding)
            } else {
                null
            }
        } finally {
            conn?.disconnect()
        }
    }

    private fun buildResponse(file: File, mime: String, encoding: String?): WebResourceResponse? {
        return try {
            val headers = mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "public, max-age=1209600"
            )
            WebResourceResponse(mime, encoding, 200, "OK", headers, FileInputStream(file))
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    private fun trimCacheIfNeeded(dir: File) {
        val now = System.currentTimeMillis()
        dir.listFiles()?.forEach { f ->
            if (f.isFile && f.name.endsWith(".tmp") && now - f.lastModified() > 10L * 60L * 1000L) {
                f.delete()
            }
        }
        val files = dir.listFiles()?.filter { it.isFile && it.name.endsWith(".bin") } ?: return
        var total = files.sumOf { it.length() }
        if (total <= MAX_CACHE_BYTES) return
        val sorted = files.sortedBy { it.lastModified() }
        for (f in sorted) {
            if (total <= (MAX_CACHE_BYTES * 8L / 10L)) break
            val len = f.length()
            if (f.delete()) {
                total -= len
            }
        }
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
    }
}
