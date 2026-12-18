package jp.thers.comfortabletact

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.Toast
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * GitHub Releases API を使ったアプリ内アップデートチェッカー＆ダウンローダー
 */
object AppUpdater {

    private const val LATEST_RELEASE_API =
        "https://api.github.com/repos/tadanokitsune/comfortable-tact-mobile/releases/latest"
    private const val ALLOWED_DOWNLOAD_PREFIX =
        "https://github.com/tadanokitsune/comfortable-tact-mobile/releases/"
    private const val OFFICIAL_FALLBACK_APK_URL =
        "https://github.com/tadanokitsune/comfortable-tact-mobile/releases/latest/download/comfortable-tact-mobile.apk"
    private val ALLOWED_REDIRECT_HOSTS = setOf(
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com"
    )

    @Volatile
    private var verifiedDownloadUrl: String = ""

    @Volatile
    private var verifiedLatestVersion: String = ""

    private val executor = Executors.newSingleThreadExecutor()

    data class UpdateInfo(
        val hasUpdate: Boolean,
        val currentVersion: String,
        val latestVersion: String,
        val downloadUrl: String,
        val releaseNotes: String,
        val errorMessage: String = ""
    ) {
        fun toJsonString(): String {
            return JSONObject().apply {
                put("hasUpdate", hasUpdate)
                put("currentVersion", currentVersion)
                put("latestVersion", latestVersion)
                put("downloadUrl", downloadUrl)
                put("releaseNotes", releaseNotes)
                put("errorMessage", errorMessage)
            }.toString()
        }
    }

    fun getCurrentVersionName(context: Context): String {
        return try {
            val info = context.packageManager.getPackageInfo(context.packageName, 0)
            info.versionName ?: "0.0.0"
        } catch (_: Exception) {
            "0.0.0"
        }
    }

    /**
     * 最新リリースを非同期で確認し、結果をコールバックで返します。
     */
    fun checkForUpdateAsync(context: Context, callback: (UpdateInfo) -> Unit) {
        val currentVersion = getCurrentVersionName(context)
        executor.execute {
            val result = try {
                val conn = (URL(LATEST_RELEASE_API).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 10_000
                    readTimeout = 10_000
                    setRequestProperty("Accept", "application/vnd.github+json")
                    setRequestProperty("User-Agent", "ComfortableTactMobile/$currentVersion")
                }
                val code = conn.responseCode
                val body = try {
                    if (code == HttpURLConnection.HTTP_OK) {
                        conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                    } else {
                        null
                    }
                } finally {
                    conn.disconnect()
                }

                if (body == null) {
                    val msg = if (code == 404) {
                        "公開リリースが見つかりません（リポジトリが Private の場合は Public にすると利用できます）"
                    } else {
                        "更新確認に失敗しました (HTTP $code)"
                    }
                    UpdateInfo(false, currentVersion, "", "", "", msg)
                } else {
                    val json = JSONObject(body)
                    val tagName = json.optString("tag_name", "").removePrefix("v").trim()
                    val notes = json.optString("body", "").trim()
                    val assets = json.optJSONArray("assets")
                    var apkUrl = ""
                    if (assets != null) {
                        for (i in 0 until assets.length()) {
                            val asset = assets.optJSONObject(i) ?: continue
                            val name = asset.optString("name", "")
                            if (name.endsWith(".apk", ignoreCase = true)) {
                                apkUrl = asset.optString("browser_download_url", "")
                                break
                            }
                        }
                    }

                    val isOfficialAssetUrl = apkUrl.startsWith(ALLOWED_DOWNLOAD_PREFIX)
                    val hasUpdate = tagName.isNotEmpty() &&
                        isOfficialAssetUrl &&
                        isNewerVersion(tagName, currentVersion)

                    if (hasUpdate) {
                        verifiedDownloadUrl = apkUrl
                        verifiedLatestVersion = tagName
                    }

                    UpdateInfo(
                        hasUpdate = hasUpdate,
                        currentVersion = currentVersion,
                        latestVersion = tagName,
                        downloadUrl = if (isOfficialAssetUrl) apkUrl else "",
                        releaseNotes = notes
                    )
                }
            } catch (e: Exception) {
                UpdateInfo(
                    hasUpdate = false,
                    currentVersion = currentVersion,
                    latestVersion = "",
                    downloadUrl = "",
                    releaseNotes = "",
                    errorMessage = "ネットワークエラーにより更新確認できませんでした"
                )
            }
            callback(result)
        }
    }

    /**
     * ネイティブ側で検証済みの公式 GitHub Releases URL のみを使用して APK を取得し、インストーラを起動します。
     */
    fun downloadAndInstallVerified(activity: Activity) {
        val targetUrl = verifiedDownloadUrl.takeIf { it.startsWith(ALLOWED_DOWNLOAD_PREFIX) }
            ?: OFFICIAL_FALLBACK_APK_URL
        val safeVersion = verifiedLatestVersion
            .replace(Regex("[^0-9A-Za-z._-]"), "")
            .ifBlank { "latest" }

        // Android 8+ で「不明なアプリのインストール」権限がオフなら設定画面へ案内
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            activity.runOnUiThread {
                Toast.makeText(
                    activity,
                    "アプリ内更新のため「この提供元のアプリを許可」をオンにしてからもう一度押してください",
                    Toast.LENGTH_LONG
                ).show()
                try {
                    val intent = Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${activity.packageName}")
                    )
                    activity.startActivity(intent)
                } catch (_: Exception) {
                }
            }
            return
        }

        val label = if (safeVersion == "latest") "最新版" else "v$safeVersion"
        activity.runOnUiThread {
            Toast.makeText(activity, "$label をダウンロード中...", Toast.LENGTH_SHORT).show()
        }

        executor.execute {
            try {
                val updatesDir = File(activity.cacheDir, "updates").apply { mkdirs() }
                // 古い APK キャッシュを掃除
                updatesDir.listFiles()?.forEach { it.delete() }
                val apkFile = File(updatesDir, "comfortable-tact-$safeVersion.apk")

                val ok = downloadFileWithRedirect(targetUrl, apkFile)
                if (!ok || !apkFile.exists() || apkFile.length() == 0L) {
                    activity.runOnUiThread {
                        Toast.makeText(activity, "APK のダウンロードに失敗しました", Toast.LENGTH_LONG).show()
                    }
                    return@execute
                }

                val contentUri = FileProvider.getUriForFile(
                    activity,
                    "${activity.packageName}.fileprovider",
                    apkFile
                )

                val installIntent = Intent(Intent.ACTION_VIEW).apply {
                    setDataAndType(contentUri, "application/vnd.android.package-archive")
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }

                activity.runOnUiThread {
                    try {
                        activity.startActivity(installIntent)
                    } catch (_: Exception) {
                        Toast.makeText(activity, "インストーラを起動できませんでした", Toast.LENGTH_LONG).show()
                    }
                }
            } catch (_: Exception) {
                activity.runOnUiThread {
                    Toast.makeText(activity, "アップデート処理でエラーが発生しました", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun downloadFileWithRedirect(startUrl: String, destFile: File): Boolean {
        if (!startUrl.startsWith(ALLOWED_DOWNLOAD_PREFIX)) return false
        var currentUrl = startUrl
        for (i in 0 until 8) {
            val parsed = URL(currentUrl)
            val host = parsed.host?.lowercase() ?: return false
            if (!parsed.protocol.equals("https", ignoreCase = true) || host !in ALLOWED_REDIRECT_HOSTS) {
                return false
            }
            val conn = (parsed.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = false
                setRequestProperty("User-Agent", "ComfortableTactMobile-Updater")
            }
            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val location = conn.getHeaderField("Location") ?: return false
                    currentUrl = URL(URL(currentUrl), location).toString()
                    continue
                }
                if (code != HttpURLConnection.HTTP_OK) return false
                conn.inputStream.use { inp ->
                    FileOutputStream(destFile).use { out ->
                        inp.copyTo(out)
                    }
                }
                return true
            } finally {
                conn.disconnect()
            }
        }
        return false
    }

    internal fun isNewerVersion(latest: String, current: String): Boolean {
        val lParts = latest.split(".").mapNotNull { it.toIntOrNull() }
        val cParts = current.split(".").mapNotNull { it.toIntOrNull() }
        val maxLen = maxOf(lParts.size, cParts.size)
        for (i in 0 until maxLen) {
            val l = lParts.getOrElse(i) { 0 }
            val c = cParts.getOrElse(i) { 0 }
            if (l != c) return l > c
        }
        return false
    }
}
