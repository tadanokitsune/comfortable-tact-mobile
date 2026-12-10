package jp.thers.comfortabletact

import android.app.DownloadManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.provider.MediaStore
import android.util.LruCache
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

/**
 * アプリ内 PDF ビューア
 *
 * 端末の「ダウンロード」フォルダを汚さず、一時キャッシュに PDF を取得して
 * Android 標準の PdfRenderer で高解像度レンダリング・縦スクロール閲覧できます。
 * 必要な資料だけ右上の「保存」ボタンからダウンロードフォルダへ保存できます。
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
    private lateinit var btnZoom: Button
    private lateinit var btnMore: Button
    private lateinit var zoomContainer: ZoomablePdfContainer
    private lateinit var rvPages: RecyclerView
    private lateinit var loadingLayout: LinearLayout
    private lateinit var tvLoadingStatus: TextView

    private val ioExecutor = Executors.newSingleThreadExecutor()
    private val renderExecutor = Executors.newSingleThreadExecutor()
    private val rendererLock = Any()

    private var pdfFile: File? = null
    private var isTemporaryFile: Boolean = true
    private var fileDescriptor: ParcelFileDescriptor? = null
    private var pdfRenderer: PdfRenderer? = null
    private var pageAdapter: PdfPageAdapter? = null

    private val zoomSteps = floatArrayOf(1.0f, 1.5f, 2.2f)
    private var zoomIndex = 0
    private var pdfUrl: String = ""
    private var localFilePath: String = ""
    private var folderName: String = FavoritePdfStore.DEFAULT_FOLDER
    private var fileName: String = "document.pdf"
    private var userAgent: String = ""
    private var currentFavoriteId: String? = null

    // ページ描画結果のメモリキャッシュ（最大 8 ページ分）
    private val bitmapCache = object : LruCache<Int, Bitmap>(8) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_pdf_viewer)

        tvFileName = findViewById(R.id.tvFileName)
        tvPageInfo = findViewById(R.id.tvPageInfo)
        btnFavorite = findViewById(R.id.btnFavorite)
        btnZoom = findViewById(R.id.btnZoom)
        btnMore = findViewById(R.id.btnMore)
        zoomContainer = findViewById(R.id.zoomContainer)
        rvPages = findViewById(R.id.rvPages)
        loadingLayout = findViewById(R.id.loadingLayout)
        tvLoadingStatus = findViewById(R.id.tvLoadingStatus)

        zoomContainer.onZoomChanged = { scale ->
            btnZoom.text = "${(scale * 100).toInt()}%"
        }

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
        btnZoom.setOnClickListener { cycleZoom() }
        btnMore.setOnClickListener { showMoreMenu(it) }

        val layoutManager = LinearLayoutManager(this)
        rvPages.layoutManager = layoutManager
        rvPages.addOnScrollListener(object : RecyclerView.OnScrollListener() {
            override fun onScrolled(recyclerView: RecyclerView, dx: Int, dy: Int) {
                updateCurrentPageIndicator(layoutManager)
            }
        })

        if (pdfUrl.isBlank() && localFilePath.isBlank()) {
            Toast.makeText(this, "PDF が見つかりませんでした", Toast.LENGTH_SHORT).show()
            finish()
            return
        }

        fetchAndOpenPdf()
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

    private fun cycleZoom() {
        val current = zoomContainer.currentScale
        val next = when {
            current < 1.3f -> 1.6f
            current < 2.1f -> 2.4f
            else -> 1.0f
        }
        zoomContainer.setZoom(next)
    }

    private fun updateCurrentPageIndicator(layoutManager: LinearLayoutManager) {
        val total = pdfRenderer?.pageCount ?: 0
        if (total <= 0) return
        val firstVisible = layoutManager.findFirstVisibleItemPosition()
        val current = if (firstVisible >= 0) firstVisible + 1 else 1
        tvPageInfo.text = "$current / $total ページ"
    }

    private fun fetchAndOpenPdf() {
        ioExecutor.execute {
            try {
                val targetFile: File
                if (localFilePath.isNotBlank() && File(localFilePath).exists()) {
                    // お気に入り保存済みのローカルファイルならオフラインで即開く
                    targetFile = File(localFilePath)
                    isTemporaryFile = false
                } else {
                    val cacheDir = File(cacheDir, "pdf_preview").apply { mkdirs() }
                    cacheDir.listFiles()?.forEach { old ->
                        if (System.currentTimeMillis() - old.lastModified() > 24 * 60 * 60 * 1000L) {
                            old.delete()
                        }
                    }
                    val tempFile = File(cacheDir, "preview_${System.currentTimeMillis()}.pdf")
                    val downloaded = downloadWithRedirect(pdfUrl, tempFile)
                    if (!downloaded || !tempFile.exists() || tempFile.length() == 0L) {
                        runOnUiThread {
                            tvLoadingStatus.text = "PDF の読み込みに失敗しました"
                            Toast.makeText(this, "PDF を読み込めませんでした", Toast.LENGTH_SHORT).show()
                        }
                        return@execute
                    }
                    targetFile = tempFile
                    isTemporaryFile = true
                }

                val pfd = ParcelFileDescriptor.open(targetFile, ParcelFileDescriptor.MODE_READ_ONLY)
                val renderer = PdfRenderer(pfd)

                synchronized(rendererLock) {
                    pdfFile = targetFile
                    fileDescriptor = pfd
                    pdfRenderer = renderer
                }

                val totalPages = renderer.pageCount
                runOnUiThread {
                    loadingLayout.visibility = View.GONE
                    tvPageInfo.text = "1 / $totalPages ページ"
                    val adapter = PdfPageAdapter(totalPages, zoomSteps[zoomIndex])
                    pageAdapter = adapter
                    rvPages.adapter = adapter
                }
            } catch (e: Exception) {
                runOnUiThread {
                    tvLoadingStatus.text = "PDF を開けませんでした（形式エラーまたは通信失敗）"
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
            Toast.makeText(this, "読み込み完了後に保存できます", Toast.LENGTH_SHORT).show()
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
                        Toast.makeText(this, "保存に失敗しました", Toast.LENGTH_SHORT).show()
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
                Toast.makeText(this, "保存に失敗しました", Toast.LENGTH_SHORT).show()
            }
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        ioExecutor.shutdownNow()
        renderExecutor.shutdownNow()
        synchronized(rendererLock) {
            try {
                pdfRenderer?.close()
            } catch (_: Exception) {
            }
            try {
                fileDescriptor?.close()
            } catch (_: Exception) {
            }
            pdfRenderer = null
            fileDescriptor = null
            if (isTemporaryFile) {
                pdfFile?.delete()
            }
        }
    }

    private inner class PdfPageAdapter(
        private val pageCount: Int,
        private var zoomScale: Float
    ) : RecyclerView.Adapter<PdfPageAdapter.PageViewHolder>() {

        private val screenWidthPx: Int = resources.displayMetrics.widthPixels

        fun updateZoom(newScale: Float) {
            zoomScale = newScale
            notifyDataSetChanged()
        }

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): PageViewHolder {
            val container = FrameLayout(parent.context).apply {
                setPadding(12, 6, 12, 6)
            }
            val imageView = ImageView(parent.context).apply {
                adjustViewBounds = true
                scaleType = ImageView.ScaleType.FIT_CENTER
                setBackgroundColor(Color.WHITE)
                elevation = 4f
            }
            container.addView(
                imageView,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                )
            )
            return PageViewHolder(container, imageView)
        }

        override fun getItemCount(): Int = pageCount

        override fun onBindViewHolder(holder: PageViewHolder, position: Int) {
            holder.boundPosition = position

            val cached = bitmapCache.get(position)
            if (cached != null && !cached.isRecycled) {
                holder.imageView.setImageBitmap(cached)
                return
            }

            holder.imageView.setImageDrawable(null)
            renderExecutor.execute {
                val bmp = renderPageBitmap(position) ?: return@execute
                bitmapCache.put(position, bmp)
                runOnUiThread {
                    if (holder.boundPosition == position) {
                        holder.imageView.setImageBitmap(bmp)
                    }
                }
            }
        }

        private fun renderPageBitmap(pageIndex: Int): Bitmap? {
            synchronized(rendererLock) {
                val renderer = pdfRenderer ?: return null
                if (pageIndex < 0 || pageIndex >= renderer.pageCount) return null
                return try {
                    renderer.openPage(pageIndex).use { page ->
                        // ピンチ拡大しても文字がくっきり読めるよう画面幅の 2.0 倍（最大 2000px）で描画
                        val renderWidth = (screenWidthPx * 2.0f).toInt().coerceIn(720, 2000)
                        val renderHeight = (renderWidth.toFloat() * page.height / page.width)
                            .toInt()
                            .coerceAtLeast(100)
                        val bitmap = Bitmap.createBitmap(renderWidth, renderHeight, Bitmap.Config.ARGB_8888)
                        bitmap.eraseColor(Color.WHITE)
                        page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                        bitmap
                    }
                } catch (_: Exception) {
                    null
                }
            }
        }

        inner class PageViewHolder(
            container: View,
            val imageView: ImageView
        ) : RecyclerView.ViewHolder(container) {
            var boundPosition: Int = -1
        }
    }
}
