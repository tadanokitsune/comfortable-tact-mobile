package jp.thers.comfortabletact

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * AE3 (ae3.nagoya) ページ専用のスライド式 PDF ボトムシート制御クラス
 *
 * - 画面右下の「📄 PDF」ボタンから開閉（非モーダルなので上の AE3 画面もそのまま操作可能）
 * - 上部ハンドルバーの上下ドラッグでシートの高さを自由に調整（下まで下げると自動で閉じる）
 * - オフライン保存資料（FavoritePdfStore）および端末内の PDF ファイルの両方を表示可能
 * - シート内の「← TACT」ボタンから直前の TACT ページへ 1 タップで復帰
 */
class Ae3PdfSheetController(
    private val context: Context,
    private val rootContainer: FrameLayout,
    private val fabButton: TextView,
    private val sheetContainer: LinearLayout,
    private val handleArea: View,
    private val handleBar: View,
    private val btnBackToTact: TextView,
    private val tvTitle: TextView,
    private val tvPageInfo: TextView,
    private val btnShowList: TextView,
    private val btnClose: TextView,
    private val divider: View,
    private val pickerScroll: ScrollView,
    private val btnPickLocalPdf: TextView,
    private val tvOfflineHeader: TextView,
    private val offlineListContainer: LinearLayout,
    private val pdfViewerWrap: FrameLayout,
    private val pdfWebView: WebView,
    private val loadingOverlay: LinearLayout,
    private val tvLoadingText: TextView,
    private val onBackToTact: () -> Unit,
    private val onRequestLocalPdfPick: () -> Unit,
    private val onSheetVisibilityChanged: (Boolean) -> Unit
) {

    private val density = context.resources.displayMetrics.density
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var isAe3Active = false
    private var isSheetVisible = false
    private var isDarkMode = false
    private var isPdfWebViewInitialized = false

    private var currentPdfFile: File? = null
    private var currentPdfName: String = ""
    private var lastSheetHeightPx: Int = 0

    init {
        setupButtons()
        setupDragHandle()
        applyTheme(false)
    }

    private fun dp(value: Float): Int = (value * density).roundToInt()

    private fun setupButtons() {
        fabButton.setOnClickListener {
            openSheet()
        }
        btnBackToTact.setOnClickListener {
            closeSheet()
            onBackToTact()
        }
        btnShowList.setOnClickListener {
            showPickerView()
        }
        btnClose.setOnClickListener {
            closeSheet()
        }
        btnPickLocalPdf.setOnClickListener {
            onRequestLocalPdfPick()
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun setupDragHandle() {
        var startRawY = 0f
        var startHeight = 0
        var lastDeltaY = 0f

        handleArea.setOnTouchListener { view, event ->
            val parentHeight = rootContainer.height.takeIf { it > 0 }
                ?: context.resources.displayMetrics.heightPixels
            val minHeight = (parentHeight * 0.22f).roundToInt()
            val closeThreshold = (parentHeight * 0.18f).roundToInt()
            val maxHeight = (parentHeight * 0.92f).roundToInt()

            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    view.parent?.requestDisallowInterceptTouchEvent(true)
                    startRawY = event.rawY
                    startHeight = sheetContainer.height.takeIf { it > 0 } ?: (parentHeight * 0.56f).roundToInt()
                    lastDeltaY = 0f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    view.parent?.requestDisallowInterceptTouchEvent(true)
                    val deltaY = event.rawY - startRawY
                    lastDeltaY = deltaY
                    // 上にドラッグすると高さが増え、下にドラッグすると高さが減る
                    val targetHeight = (startHeight - deltaY.roundToInt()).coerceIn(dp(72f), maxHeight)
                    val lp = sheetContainer.layoutParams
                    lp.height = targetHeight
                    sheetContainer.layoutParams = lp
                    true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    view.parent?.requestDisallowInterceptTouchEvent(false)
                    val curHeight = sheetContainer.height
                    if (curHeight < closeThreshold || (lastDeltaY > dp(120f) && curHeight < (parentHeight * 0.32f))) {
                        closeSheet()
                    } else {
                        val clamped = curHeight.coerceIn(minHeight, maxHeight)
                        val lp = sheetContainer.layoutParams
                        lp.height = clamped
                        sheetContainer.layoutParams = lp
                        lastSheetHeightPx = clamped
                    }
                    true
                }
                else -> false
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensurePdfWebViewInitialized() {
        if (isPdfWebViewInitialized) return
        isPdfWebViewInitialized = true

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .build()

        val settings = pdfWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.allowFileAccess = false
        settings.cacheMode = WebSettings.LOAD_NO_CACHE

        pdfWebView.addJavascriptInterface(SheetPdfBridge(), "PdfViewerBridge")

        pdfWebView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url ?: return null
                if (uri.host == "appassets.androidplatform.net" && uri.path == "/current.pdf") {
                    val file = currentPdfFile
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

    fun isSheetOpen(): Boolean = isSheetVisible

    fun setAe3Mode(active: Boolean) {
        isAe3Active = active
        if (!active) {
            fabButton.visibility = View.GONE
            if (isSheetVisible) {
                isSheetVisible = false
                sheetContainer.visibility = View.GONE
                onSheetVisibilityChanged(false)
            }
        } else {
            fabButton.visibility = if (isSheetVisible) View.GONE else View.VISIBLE
        }
    }

    fun openSheet() {
        if (!isAe3Active) return
        val parentHeight = rootContainer.height.takeIf { it > 0 }
            ?: context.resources.displayMetrics.heightPixels
        val defaultHeight = if (lastSheetHeightPx > 0) {
            lastSheetHeightPx.coerceIn((parentHeight * 0.25f).roundToInt(), (parentHeight * 0.90f).roundToInt())
        } else {
            (parentHeight * 0.56f).roundToInt()
        }
        val lp = sheetContainer.layoutParams
        lp.height = defaultHeight
        sheetContainer.layoutParams = lp

        isSheetVisible = true
        fabButton.visibility = View.GONE
        sheetContainer.visibility = View.VISIBLE
        onSheetVisibilityChanged(true)

        // すでに開いていた PDF があればそのまま続きを表示、なければ一覧を表示
        val existing = currentPdfFile
        if (existing != null && existing.exists() && isPdfWebViewInitialized) {
            showViewerHeaderOnly()
        } else {
            showPickerView()
        }
    }

    fun closeSheet() {
        if (!isSheetVisible) return
        isSheetVisible = false
        sheetContainer.visibility = View.GONE
        if (isAe3Active) {
            fabButton.visibility = View.VISIBLE
        }
        onSheetVisibilityChanged(false)
    }

    fun applyTheme(isDark: Boolean) {
        isDarkMode = isDark

        // フローティングボタン
        fabButton.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#1E3A8A") else Color.parseColor("#002C76"))
            setStroke(dp(1f).coerceAtLeast(1), Color.parseColor("#60A5FA"))
        }

        // シート背景（上だけ角丸）
        val r = 18f * density
        sheetContainer.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
            setColor(if (isDark) Color.parseColor("#181D27") else Color.parseColor("#FFFFFF"))
            setStroke(dp(1f).coerceAtLeast(1), if (isDark) Color.parseColor("#334155") else Color.parseColor("#CBD5E1"))
        }

        // ハンドルバー
        handleBar.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#64748B") else Color.parseColor("#94A3B8"))
        }

        // ← TACT ボタン
        btnBackToTact.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#1D4ED8") else Color.parseColor("#002C76"))
        }

        // タイトル・サブテキスト
        tvTitle.setTextColor(if (isDark) Color.parseColor("#F1F5F9") else Color.parseColor("#0F172A"))
        tvPageInfo.setTextColor(if (isDark) Color.parseColor("#94A3B8") else Color.parseColor("#64748B"))
        tvOfflineHeader.setTextColor(if (isDark) Color.parseColor("#CBD5E1") else Color.parseColor("#334155"))
        tvLoadingText.setTextColor(if (isDark) Color.parseColor("#E2E8F0") else Color.parseColor("#334155"))
        loadingOverlay.setBackgroundColor(if (isDark) Color.parseColor("#EE181D27") else Color.parseColor("#EEF8FAFC"))

        // 一覧・閉じるボタン
        val subBtnBgColor = if (isDark) Color.parseColor("#263042") else Color.parseColor("#E2E8F0")
        val subBtnTextColor = if (isDark) Color.parseColor("#F1F5F9") else Color.parseColor("#1E293B")
        listOf(btnShowList, btnClose).forEach { btn ->
            btn.background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f * density
                setColor(subBtnBgColor)
            }
            btn.setTextColor(subBtnTextColor)
        }

        // 区切り線
        divider.setBackgroundColor(if (isDark) Color.parseColor("#2D3748") else Color.parseColor("#E2E8F0"))

        // 端末から開くボタン
        btnPickLocalPdf.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 12f * density
            setColor(if (isDark) Color.parseColor("#2563EB") else Color.parseColor("#1A56DB"))
        }

        if (pickerScroll.visibility == View.VISIBLE) {
            refreshOfflinePdfList()
        }
    }

    private fun showPickerView() {
        tvTitle.text = "PDF 資料を選択"
        tvPageInfo.visibility = View.GONE
        btnShowList.visibility = View.GONE
        pdfViewerWrap.visibility = View.GONE
        pickerScroll.visibility = View.VISIBLE
        refreshOfflinePdfList()
    }

    private fun showViewerHeaderOnly() {
        tvTitle.text = currentPdfName.ifBlank { "document.pdf" }
        btnShowList.visibility = View.VISIBLE
        pickerScroll.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
    }

    fun refreshOfflinePdfList() {
        offlineListContainer.removeAllViews()
        val list = FavoritePdfStore.listAll(context)

        if (list.isEmpty()) {
            val emptyTv = TextView(context).apply {
                text = "オフライン保存された資料はまだありません。\n上のボタンから端末内の PDF を開くか、TACT の資料タブで「☆」保存するとここに表示されます。"
                textSize = 12.5f
                setTextColor(if (isDarkMode) Color.parseColor("#94A3B8") else Color.parseColor("#64748B"))
                setPadding(dp(8f), dp(14f), dp(8f), dp(14f))
                setLineSpacing(dp(3f).toFloat(), 1f)
            }
            offlineListContainer.addView(emptyTv)
            return
        }

        val grouped = linkedMapOf<String, MutableList<FavoritePdfStore.FavoritePdf>>()
        for (item in list) {
            val folder = item.folderName.trim().ifEmpty { FavoritePdfStore.DEFAULT_FOLDER }
            grouped.getOrPut(folder) { mutableListOf() }.add(item)
        }
        val sortedFolders = grouped.keys.sortedWith { a, b ->
            when {
                a == FavoritePdfStore.DEFAULT_FOLDER && b == FavoritePdfStore.DEFAULT_FOLDER -> 0
                a == FavoritePdfStore.DEFAULT_FOLDER -> 1
                b == FavoritePdfStore.DEFAULT_FOLDER -> -1
                else -> a.compareTo(b)
            }
        }

        for (folder in sortedFolders) {
            val items = grouped[folder].orEmpty()
            if (items.isEmpty()) continue

            val folderTitle = TextView(context).apply {
                text = "📁 $folder (${items.size})"
                textSize = 12f
                setTypeface(null, Typeface.BOLD)
                setTextColor(if (isDarkMode) Color.parseColor("#94A3B8") else Color.parseColor("#475569"))
                setPadding(dp(2f), dp(10f), dp(2f), dp(4f))
            }
            offlineListContainer.addView(folderTitle)

            for (item in items) {
                val card = LinearLayout(context).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    isClickable = true
                    isFocusable = true
                    setPadding(dp(12f), dp(10f), dp(12f), dp(10f))
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.RECTANGLE
                        cornerRadius = 10f * density
                        setColor(if (isDarkMode) Color.parseColor("#222938") else Color.parseColor("#F8FAFC"))
                        setStroke(
                            dp(1f).coerceAtLeast(1),
                            if (isDarkMode) Color.parseColor("#334155") else Color.parseColor("#E2E8F0")
                        )
                    }
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply {
                        bottomMargin = dp(8f)
                    }
                }

                val nameTv = TextView(context).apply {
                    text = item.fileName
                    textSize = 13.5f
                    setTypeface(null, Typeface.BOLD)
                    maxLines = 2
                    ellipsize = TextUtils.TruncateAt.END
                    setTextColor(if (isDarkMode) Color.parseColor("#F1F5F9") else Color.parseColor("#0F172A"))
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
                }

                val sizeTv = TextView(context).apply {
                    text = formatBytes(item.sizeBytes)
                    textSize = 11f
                    setTextColor(if (isDarkMode) Color.parseColor("#94A3B8") else Color.parseColor("#64748B"))
                    setPadding(dp(8f), 0, 0, 0)
                }

                card.addView(nameTv)
                card.addView(sizeTv)
                card.setOnClickListener {
                    openLocalFile(File(item.localPath), item.fileName)
                }
                offlineListContainer.addView(card)
            }
        }
    }

    fun openPdfFromUri(uri: Uri, displayName: String?) {
        val safeName = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: "selected.pdf"
        if (!isSheetVisible && isAe3Active) {
            openSheet()
        }
        tvTitle.text = safeName
        tvPageInfo.visibility = View.GONE
        btnShowList.visibility = View.VISIBLE
        pickerScroll.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        loadingOverlay.visibility = View.VISIBLE
        tvLoadingText.text = "PDF を読み込んでいます..."

        ioExecutor.execute {
            try {
                val tempDir = File(context.cacheDir, "ae3_temp_pdf").apply { mkdirs() }
                // 古い一時ファイルを掃除
                tempDir.listFiles()?.forEach { old ->
                    if (old.isFile) old.delete()
                }
                val tempFile = File(tempDir, "ae3_${System.currentTimeMillis()}.pdf")
                context.contentResolver.openInputStream(uri)?.use { input ->
                    FileOutputStream(tempFile).use { output ->
                        input.copyTo(output, bufferSize = 16 * 1024)
                    }
                } ?: throw IllegalStateException("ファイルを開けませんでした")

                if (!tempFile.exists() || tempFile.length() == 0L) {
                    throw IllegalStateException("PDF ファイルが空です")
                }

                sheetContainer.post {
                    openLocalFile(tempFile, safeName)
                }
            } catch (_: Exception) {
                sheetContainer.post {
                    loadingOverlay.visibility = View.GONE
                    Toast.makeText(context, "PDF を読み込めませんでした", Toast.LENGTH_SHORT).show()
                    showPickerView()
                }
            }
        }
    }

    private fun openLocalFile(file: File, displayName: String) {
        if (!file.exists()) {
            Toast.makeText(context, "PDF ファイルが見つかりませんでした", Toast.LENGTH_SHORT).show()
            showPickerView()
            return
        }
        ensurePdfWebViewInitialized()
        currentPdfFile = file
        currentPdfName = displayName

        tvTitle.text = displayName
        tvPageInfo.text = ""
        tvPageInfo.visibility = View.GONE
        btnShowList.visibility = View.VISIBLE
        pickerScroll.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        loadingOverlay.visibility = View.VISIBLE
        tvLoadingText.text = "PDF を読み込んでいます..."

        // キャッシュを回避するためクエリにタイムスタンプを付けて読み込み
        pdfWebView.loadUrl(
            "https://appassets.androidplatform.net/assets/pdf_viewer.html?t=${System.currentTimeMillis()}"
        )
    }

    private fun formatBytes(bytes: Long): String {
        if (bytes <= 0L) return ""
        if (bytes < 1024L) return "${bytes} B"
        if (bytes < 1024L * 1024L) return String.format("%.1f KB", bytes / 1024.0)
        return String.format("%.1f MB", bytes / (1024.0 * 1024.0))
    }

    fun destroy() {
        ioExecutor.shutdownNow()
        try {
            pdfWebView.stopLoading()
            pdfWebView.destroy()
        } catch (_: Exception) {
        }
    }

    inner class SheetPdfBridge {
        @JavascriptInterface
        fun onLoaded(totalPages: Int) {
            sheetContainer.post {
                loadingOverlay.visibility = View.GONE
                if (totalPages > 0) {
                    tvPageInfo.text = "1 / $totalPages ページ"
                    tvPageInfo.visibility = View.VISIBLE
                }
            }
        }

        @JavascriptInterface
        fun onPageChanged(currentPage: Int, totalPages: Int) {
            sheetContainer.post {
                loadingOverlay.visibility = View.GONE
                if (totalPages > 0) {
                    tvPageInfo.text = "$currentPage / $totalPages ページ"
                    tvPageInfo.visibility = View.VISIBLE
                }
            }
        }

        @JavascriptInterface
        fun onLoadError(message: String) {
            sheetContainer.post {
                loadingOverlay.visibility = View.GONE
                Toast.makeText(context, message.ifBlank { "PDF の表示に失敗しました" }, Toast.LENGTH_SHORT).show()
            }
        }
    }
}
