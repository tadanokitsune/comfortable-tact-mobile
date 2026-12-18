package jp.thers.comfortabletact

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * アプリ内 PDF ビューア（PDF.js オフライン同梱版）
 *
 * - 手書き注釈（Ink）・蛍光ペン・コメント等の PDF 注釈を完全描画
 * - 端末の「ダウンロード」フォルダを汚さず一時キャッシュまたはオフライン保存ファイルを表示
 * - WebView ネイティブの 2 本指ピンチズーム＆慣性スクロールに対応
 * - 「☆/★」でお気に入りオフライン保存、「⋯」からダウンロード／共有が可能
 */
class PdfViewerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_PDF_URL = "extra_pdf_url"
        const val EXTRA_FILE_NAME = "extra_file_name"
        const val EXTRA_USER_AGENT = "extra_user_agent"
        const val EXTRA_LOCAL_FILE_PATH = "extra_local_file_path"
        const val EXTRA_FOLDER_NAME = "extra_folder_name"
    }

    private lateinit var tvFileName: TextView
    private lateinit var tvPageInfo: TextView
    private lateinit var btnFavorite: Button
    private lateinit var btnMore: Button
    private lateinit var pdfWebView: WebView
    private lateinit var loadingLayout: LinearLayout
    private lateinit var tvLoadingStatus: TextView

    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var pdfFile: File? = null
    private var isTemporaryFile: Boolean = true
    private var pdfUrl: String = ""
    private var localFilePath: String = ""
    private var folderName: String = FavoritePdfStore.DEFAULT_FOLDER
    private var fileName: String = "document.pdf"
    private var userAgent: String = ""
    private var currentFavoriteId: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pdf_viewer)

        tvFileName = findViewById(R.id.tvFileName)
        tvPageInfo = findViewById(R.id.tvPageInfo)
        btnFavorite = findViewById(R.id.btnFavorite)
        btnMore = findViewById(R.id.btnMore)
        pdfWebView = findViewById(R.id.pdfWebView)
        loadingLayout = findViewById(R.id.loadingLayout)
        tvLoadingStatus = findViewById(R.id.tvLoadingStatus)

        pdfUrl = intent.getStringExtra(EXTRA_PDF_URL) ?: ""
        localFilePath = intent.getStringExtra(EXTRA_LOCAL_FILE_PATH) ?: ""
        folderName = intent.getStringExtra(EXTRA_FOLDER_NAME)?.takeIf { it.isNotBlank() }
            ?: FavoritePdfStore.DEFAULT_FOLDER
        fileName = intent.getStringExtra(EXTRA_FILE_NAME)?.takeIf { it.isNotBlank() } ?: "document.pdf"
        userAgent = intent.getStringExtra(EXTRA_USER_AGENT) ?: ""

        tvFileName.text = fileName
        refreshFavoriteButtonState()

        findViewById<Button>(R.id.btnBack).setOnClickListener { finish() }
        btnFavorite.setOnClickListener { toggleFavorite() }
        btnMore.setOnClickListener { showMoreMenu(it) }

        setupPdfWebView()

        if (pdfUrl.isBlank() && localFilePath.isBlank()) {
            Toast.makeText(this, "PDF が見つかりませんでした", Toast.LENGTH_SHORT).show()
            finish()
            return
        }

        fetchAndOpenPdf()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupPdfWebView() {
        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val settings = pdfWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true

        pdfWebView.addJavascriptInterface(PdfViewerBridge(), "PdfViewerBridge")

        pdfWebView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url ?: return null
                // 現在開いているローカル PDF ファイルを直接配信（完全オフライン対応）
                if (uri.host == "appassets.androidplatform.net" && uri.path == "/current.pdf") {
                    val file = pdfFile
                    if (file != null && file.exists()) {
                        return try {
                            WebResourceResponse(
                                "application/pdf",
                                null,
                                FileInputStream(file)
                            )
                        } catch (_: Exception) {
                            null
                        }
                    }
                }
                return assetLoader.shouldInterceptRequest(uri)
            }
        }
    }

    private fun refreshFavoriteButtonState() {
        val fav = FavoritePdfStore.findByUrlOrPath(this, pdfUrl, localFilePath.ifBlank { null })
        currentFavoriteId = fav?.id
        btnFavorite.text = if (currentFavoriteId != null) "★" else "☆"
    }

    private fun toggleFavorite() {
        val existingId = currentFavoriteId
        if (existingId != null) {
            FavoritePdfStore.removeById(this, existingId)
            currentFavoriteId = null
            btnFavorite.text = "☆"
            Toast.makeText(this, "お気に入りから削除しました", Toast.LENGTH_SHORT).show()
            return
        }
        val source = pdfFile
        if (source == null || !source.exists()) {
            Toast.makeText(this, "読み込み完了後にお気に入り登録できます", Toast.LENGTH_SHORT).show()
            return
        }
        ioExecutor.execute {
            val saved = FavoritePdfStore.addFavorite(this, source, fileName, pdfUrl, folderName)
            runOnUiThread {
                if (saved != null) {
                    currentFavoriteId = saved.id
                    btnFavorite.text = "★"
                    Toast.makeText(
                        this,
                        "「${saved.folderName}」にオフライン保存しました",
                        Toast.LENGTH_SHORT
                    ).show()
                } else {
                    Toast.makeText(this, "お気に入り保存に失敗しました", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun fetchAndOpenPdf() {
        ioExecutor.execute {
            try {
                val targetFile: File
                val existingFav = if (localFilePath.isBlank() && pdfUrl.isNotBlank()) {
                    FavoritePdfStore.findByUrlOrPath(this, pdfUrl, null)
                } else {
                    null
                }

                if (localFilePath.isNotBlank() && File(localFilePath).exists()) {
                    targetFile = File(localFilePath)
                    isTemporaryFile = false
                } else if (existingFav != null && File(existingFav.localPath).exists()) {
                    // お気に入り保存済みの PDF は通信せずローカルから即表示
                    targetFile = File(existingFav.localPath)
                    isTemporaryFile = false
                } else {
                    val fetchRes = PdfAutoCache.getOrFetchPdf(applicationContext, pdfUrl, userAgent)
                    val fetchedFile = fetchRes.file
                    if (fetchedFile == null || !fetchedFile.exists() || fetchedFile.length() == 0L) {
                        runOnUiThread {
                            tvLoadingStatus.text = "PDF の読み込みに失敗しました"
                            Toast.makeText(this, "PDF を読み込めませんでした", Toast.LENGTH_SHORT).show()
                        }
                        return@execute
                    }
                    targetFile = fetchedFile
                    isTemporaryFile = fetchRes.isTemporary
                }

                pdfFile = targetFile
                runOnUiThread {
                    pdfWebView.loadUrl("https://appassets.androidplatform.net/assets/pdf_viewer.html")
                }
            } catch (_: Exception) {
                runOnUiThread {
                    tvLoadingStatus.text = "PDF を開けませんでした"
                    Toast.makeText(this, "PDF を開けませんでした", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun downloadWithRedirect(startUrl: String, destFile: File): Boolean {
        var currentUrl = startUrl
        val cookieManager = CookieManager.getInstance()

        for (redirectCount in 0 until 8) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 20_000
                readTimeout = 30_000
                instanceFollowRedirects = false
                val cookie = cookieManager.getCookie(currentUrl)
                if (!cookie.isNullOrEmpty()) {
                    setRequestProperty("Cookie", cookie)
                }
                if (userAgent.isNotEmpty()) {
                    setRequestProperty("User-Agent", userAgent)
                }
            }

            try {
                val code = conn.responseCode
                if (code in 300..399) {
                    val location = conn.getHeaderField("Location") ?: return false
                    currentUrl = URL(URL(currentUrl), location).toString()
                    continue
                }
                if (code != HttpURLConnection.HTTP_OK) {
                    return false
                }
                conn.inputStream.use { input ->
                    FileOutputStream(destFile).use { output ->
                        input.copyTo(output)
                    }
                }
                return true
            } finally {
                conn.disconnect()
            }
        }
        return false
    }

    private fun showMoreMenu(anchor: View) {
        val popup = PopupMenu(this, anchor)
        popup.menu.add(0, 1, 0, "ダウンロード")
        popup.menu.add(0, 2, 1, "共有")
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> {
                    savePdfToDownloads()
                    true
                }
                2 -> {
                    sharePdf()
                    true
                }
                else -> false
            }
        }
        popup.show()
    }

    private fun sharePdf() {
        val sourceFile = pdfFile
        if (sourceFile == null || !sourceFile.exists()) {
            Toast.makeText(this, "読み込み完了後に共有できます", Toast.LENGTH_SHORT).show()
            return
        }

        val cleanName = fileName
            .replace(Regex("[\\\\/:*?\"<>|]"), "_")
            .trim()
            .ifEmpty { "document.pdf" }
        val safeName = if (cleanName.endsWith(".pdf", ignoreCase = true)) cleanName else "$cleanName.pdf"

        ioExecutor.execute {
            try {
                val shareDir = File(cacheDir, "pdf_share").apply { mkdirs() }
                shareDir.listFiles()?.forEach { it.delete() }
                val shareFile = File(shareDir, safeName)
                sourceFile.copyTo(shareFile, overwrite = true)

                val contentUri = FileProvider.getUriForFile(
                    this,
                    "${packageName}.fileprovider",
                    shareFile
                )

                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "application/pdf"
                    putExtra(Intent.EXTRA_STREAM, contentUri)
                    putExtra(Intent.EXTRA_SUBJECT, safeName)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }

                runOnUiThread {
                    try {
                        startActivity(Intent.createChooser(shareIntent, "PDF を共有"))
                    } catch (_: Exception) {
                        Toast.makeText(this, "共有できるアプリが見つかりませんでした", Toast.LENGTH_SHORT).show()
                    }
                }
            } catch (_: Exception) {
                runOnUiThread {
                    Toast.makeText(this, "共有の準備に失敗しました", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun savePdfToDownloads() {
        val sourceFile = pdfFile
        if (sourceFile == null || !sourceFile.exists()) {
            Toast.makeText(this, "読み込み完了後にダウンロードできます", Toast.LENGTH_SHORT).show()
            return
        }

        val safeName = if (fileName.endsWith(".pdf", ignoreCase = true)) {
            fileName
        } else {
            "$fileName.pdf"
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ioExecutor.execute {
                try {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                    }
                    val resolver = contentResolver
                    val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        ?: throw IllegalStateException("MediaStore insert failed")

                    resolver.openOutputStream(uri)?.use { out ->
                        sourceFile.inputStream().use { inp -> inp.copyTo(out) }
                    }
                    runOnUiThread {
                        Toast.makeText(this, "ダウンロードフォルダに保存しました: $safeName", Toast.LENGTH_SHORT).show()
                    }
                } catch (_: Exception) {
                    runOnUiThread {
                        Toast.makeText(this, "ダウンロードに失敗しました", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        } else {
            try {
                val request = DownloadManager.Request(Uri.parse(pdfUrl))
                val cookie = CookieManager.getInstance().getCookie(pdfUrl)
                if (!cookie.isNullOrEmpty()) request.addRequestHeader("Cookie", cookie)
                if (userAgent.isNotEmpty()) request.addRequestHeader("User-Agent", userAgent)
                request.setTitle(safeName)
                request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeName)
                val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(request)
                Toast.makeText(this, "ダウンロードを開始しました: $safeName", Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Toast.makeText(this, "ダウンロードに失敗しました", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        ioExecutor.shutdownNow()
        pdfWebView.destroy()
        if (isTemporaryFile) {
            pdfFile?.delete()
        }
    }

    inner class PdfViewerBridge {
        @JavascriptInterface
        fun onLoaded(totalPages: Int) {
            runOnUiThread {
                loadingLayout.visibility = View.GONE
                tvPageInfo.text = "1 / $totalPages ページ"
            }
        }

        @JavascriptInterface
        fun onPageChanged(current: Int, total: Int) {
            runOnUiThread {
                tvPageInfo.text = "$current / $total ページ"
            }
        }

        @JavascriptInterface
        fun onLoadError(message: String) {
            runOnUiThread {
                loadingLayout.visibility = View.GONE
                Toast.makeText(this@PdfViewerActivity, message, Toast.LENGTH_LONG).show()
            }
        }
    }
}
