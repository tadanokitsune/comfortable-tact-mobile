package jp.thers.comfortabletact

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

/**
 * お気に入り登録した PDF 資料をアプリ内永続ストレージにオフライン保存・フォルダ管理するストア
 */
object FavoritePdfStore {

    private const val PREFS_NAME = "ctm_favorite_pdfs_prefs"
    private const val KEY_LIST_JSON = "favorite_list_json"
    private const val DIR_NAME = "favorite_pdfs"
    const val DEFAULT_FOLDER = "未分類"

    data class FavoritePdf(
        val id: String,
        val fileName: String,
        val sourceUrl: String,
        val localPath: String,
        val folderName: String,
        val savedAt: Long,
        val sizeBytes: Long
    )

    private fun normalizeFolder(name: String?): String {
        val trimmed = name?.trim() ?: ""
        return if (trimmed.isEmpty()) DEFAULT_FOLDER else trimmed
    }

    private fun loadRawList(context: Context): MutableList<FavoritePdf> {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_LIST_JSON, "[]") ?: "[]"
        val result = mutableListOf<FavoritePdf>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val localPath = obj.optString("localPath", "")
                if (localPath.isEmpty() || !File(localPath).exists()) continue
                result.add(
                    FavoritePdf(
                        id = obj.optString("id", ""),
                        fileName = obj.optString("fileName", "document.pdf"),
                        sourceUrl = obj.optString("sourceUrl", ""),
                        localPath = localPath,
                        folderName = normalizeFolder(obj.optString("folderName", DEFAULT_FOLDER)),
                        savedAt = obj.optLong("savedAt", 0L),
                        sizeBytes = obj.optLong("sizeBytes", 0L)
                    )
                )
            }
        } catch (_: Exception) {
        }
        return result
    }

    private fun saveList(context: Context, list: List<FavoritePdf>) {
        val arr = JSONArray()
        for (item in list) {
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("fileName", item.fileName)
                    put("sourceUrl", item.sourceUrl)
                    put("localPath", item.localPath)
                    put("folderName", item.folderName)
                    put("savedAt", item.savedAt)
                    put("sizeBytes", item.sizeBytes)
                }
            )
        }
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_LIST_JSON, arr.toString())
            .apply()
    }

    fun findByUrlOrPath(context: Context, sourceUrl: String, localPath: String?): FavoritePdf? {
        val list = loadRawList(context)
        return list.firstOrNull { item ->
            (!localPath.isNullOrBlank() && item.localPath == localPath) ||
                (sourceUrl.isNotBlank() && item.sourceUrl == sourceUrl)
        }
    }

    fun findById(context: Context, id: String): FavoritePdf? {
        return loadRawList(context).firstOrNull { it.id == id }
    }

    fun listAll(context: Context): List<FavoritePdf> {
        return loadRawList(context)
    }

    fun addFavorite(
        context: Context,
        sourceFile: File,
        fileName: String,
        sourceUrl: String,
        folderName: String? = null
    ): FavoritePdf? {
        if (!sourceFile.exists()) return null
        val list = loadRawList(context)
        val existing = list.firstOrNull { sourceUrl.isNotBlank() && it.sourceUrl == sourceUrl }
        if (existing != null) return existing

        val dir = File(context.filesDir, DIR_NAME).apply { mkdirs() }
        val id = UUID.randomUUID().toString()
        val destFile = File(dir, "$id.pdf")
        sourceFile.copyTo(destFile, overwrite = true)

        val entry = FavoritePdf(
            id = id,
            fileName = fileName,
            sourceUrl = sourceUrl,
            localPath = destFile.absolutePath,
            folderName = normalizeFolder(folderName),
            savedAt = System.currentTimeMillis(),
            sizeBytes = destFile.length()
        )
        list.add(0, entry)
        saveList(context, list)
        return entry
    }

    fun updateFolder(context: Context, id: String, newFolderName: String): Boolean {
        val list = loadRawList(context)
        val idx = list.indexOfFirst { it.id == id }
        if (idx < 0) return false
        val old = list[idx]
        list[idx] = old.copy(folderName = normalizeFolder(newFolderName))
        saveList(context, list)
        return true
    }

    /**
     * 指定された ID の並び順に従ってリストを並べ替えて永続保存します。
     */
    fun reorderByIds(context: Context, orderedIdsJson: String): Boolean {
        val list = loadRawList(context)
        if (list.isEmpty()) return false
        return try {
            val arr = JSONArray(orderedIdsJson)
            val idMap = list.associateBy { it.id }
            val reordered = mutableListOf<FavoritePdf>()
            val seen = mutableSetOf<String>()

            for (i in 0 until arr.length()) {
                val id = arr.optString(i, "")
                val item = idMap[id]
                if (item != null && seen.add(id)) {
                    reordered.add(item)
                }
            }
            // 渡されなかった別フォルダ等の要素も元の順序で末尾に維持
            for (item in list) {
                if (seen.add(item.id)) {
                    reordered.add(item)
                }
            }
            saveList(context, reordered)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun removeById(context: Context, id: String): Boolean {
        val list = loadRawList(context)
        val target = list.firstOrNull { it.id == id } ?: return false
        try {
            File(target.localPath).delete()
        } catch (_: Exception) {
        }
        list.removeAll { it.id == id }
        saveList(context, list)
        return true
    }

    fun listAsJson(context: Context): String {
        val list = loadRawList(context)
        val arr = JSONArray()
        for (item in list) {
            arr.put(
                JSONObject().apply {
                    put("id", item.id)
                    put("fileName", item.fileName)
                    put("sourceUrl", item.sourceUrl)
                    put("folderName", item.folderName)
                    put("savedAt", item.savedAt)
                    put("sizeBytes", item.sizeBytes)
                }
            )
        }
        return arr.toString()
    }

    fun removeByUrl(context: Context, sourceUrl: String): Boolean {
        val target = findByUrlOrPath(context, sourceUrl, null) ?: return false
        return removeById(context, target.id)
    }

    data class DirectSaveResult(
        val success: Boolean,
        val message: String,
        val entry: FavoritePdf? = null
    )

    /**
     * URL から直接ファイルをダウンロードし、PDF であることを検証したうえでお気に入り保存します。
     */
    fun downloadAndSaveFromUrl(
        context: Context,
        sourceUrl: String,
        fileName: String,
        folderName: String?,
        userAgent: String
    ): DirectSaveResult {
        val existing = findByUrlOrPath(context, sourceUrl, null)
        if (existing != null) {
            return DirectSaveResult(true, "すでに「${existing.folderName}」に保存済みです", existing)
        }

        val cacheDir = File(context.cacheDir, "pdf_direct_tmp").apply { mkdirs() }
        val tempFile = File(cacheDir, "tmp_${System.currentTimeMillis()}.bin")

        try {
            var currentUrl = sourceUrl
            val cookieManager = CookieManager.getInstance()
            var downloaded = false

            for (i in 0 until 8) {
                val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 15_000
                    readTimeout = 30_000
                    instanceFollowRedirects = false
                    val cookie = cookieManager.getCookie(currentUrl)
                    if (!cookie.isNullOrEmpty()) setRequestProperty("Cookie", cookie)
                    if (userAgent.isNotEmpty()) setRequestProperty("User-Agent", userAgent)
                }
                try {
                    val code = conn.responseCode
                    if (code in 300..399) {
                        val location = conn.getHeaderField("Location") ?: break
                        currentUrl = URL(URL(currentUrl), location).toString()
                        continue
                    }
                    if (code != HttpURLConnection.HTTP_OK) {
                        return DirectSaveResult(false, "ファイルを開けませんでした（エラー $code）")
                    }
                    conn.inputStream.use { inp ->
                        FileOutputStream(tempFile).use { out ->
                            inp.copyTo(out)
                        }
                    }
                    downloaded = true
                    break
                } finally {
                    conn.disconnect()
                }
            }

            if (!downloaded || !tempFile.exists() || tempFile.length() < 5L) {
                return DirectSaveResult(false, "ファイルの取得に失敗しました")
            }

            // 先頭4バイトが "%PDF" かどうかで確実に PDF 形式を検証
            val header = ByteArray(4)
            tempFile.inputStream().use { it.read(header) }
            val isPdfHeader = header[0] == '%'.code.toByte() &&
                header[1] == 'P'.code.toByte() &&
                header[2] == 'D'.code.toByte() &&
                header[3] == 'F'.code.toByte()

            if (!isPdfHeader) {
                return DirectSaveResult(false, "PDF ファイルではないためオフライン保存できません")
            }

            val safeName = fileName.trim().ifEmpty { "document.pdf" }
            val entry = addFavorite(context, tempFile, safeName, sourceUrl, folderName)
                ?: return DirectSaveResult(false, "保存処理に失敗しました")

            return DirectSaveResult(true, "「${entry.folderName}」にオフライン保存しました", entry)
        } catch (_: Exception) {
            return DirectSaveResult(false, "通信エラーにより保存できませんでした")
        } finally {
            try {
                tempFile.delete()
            } catch (_: Exception) {
            }
        }
    }

    /**
     * 端末内の PDF ファイル（content:// URI）を検証してオフライン保存資料へ取り込みます。
     */
    fun importFromUri(
        context: Context,
        uri: Uri,
        displayName: String?,
        folderName: String?
    ): DirectSaveResult {
        val cacheDir = File(context.cacheDir, "pdf_import_tmp").apply { mkdirs() }
        val tempFile = File(cacheDir, "import_${System.currentTimeMillis()}_${UUID.randomUUID()}.bin")
        try {
            context.contentResolver.openInputStream(uri)?.use { inp ->
                FileOutputStream(tempFile).use { out ->
                    inp.copyTo(out, bufferSize = 16 * 1024)
                }
            } ?: return DirectSaveResult(false, "ファイルを読み込めませんでした")

            if (!tempFile.exists() || tempFile.length() < 5L) {
                return DirectSaveResult(false, "ファイルが空または読み込めませんでした")
            }

            val header = ByteArray(4)
            tempFile.inputStream().use { it.read(header) }
            val isPdfHeader = header[0] == '%'.code.toByte() &&
                header[1] == 'P'.code.toByte() &&
                header[2] == 'D'.code.toByte() &&
                header[3] == 'F'.code.toByte()

            if (!isPdfHeader) {
                return DirectSaveResult(false, "PDF 形式ではないファイルは取り込めません")
            }

            val rawName = (displayName ?: "").trim().ifEmpty { "document.pdf" }
            val safeName = if (rawName.endsWith(".pdf", ignoreCase = true)) rawName else "$rawName.pdf"
            val localSourceUrl = "local://${UUID.randomUUID()}"
            val entry = addFavorite(context, tempFile, safeName, localSourceUrl, folderName)
                ?: return DirectSaveResult(false, "保存処理に失敗しました")

            return DirectSaveResult(true, "「${entry.folderName}」に追加しました", entry)
        } catch (_: Exception) {
            return DirectSaveResult(false, "ファイルの取り込みに失敗しました")
        } finally {
            try {
                tempFile.delete()
            } catch (_: Exception) {
            }
        }
    }
}
