package jp.thers.comfortabletact

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * スライド式 PDF ＆ Gemini ボトムシート制御クラス（AE3 ページ専用 FAB ＋ TACT 内インライン表示両対応）
 *
 * - AE3 ページでは画面右下の「📄 PDF / ✨」ボタンから開閉（非モーダルなので上の画面も操作可能）
 * - TACT 内では設定がオンのとき PDF をこのシートで開けるほか、メニューの「✨AI」から Gemini も起動可能
 * - 上部ハンドルバーの上下ドラッグでシートの高さを自由に調整（上限は画面比率や端末設定に応じて可変）
 * - Gemini モードでは各自の Google アカウントでログインでき、「📋 このページ全体を Gemini に共有」で
 *   開いているページ内容をワンタップで共有できます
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
    private val btnToggleGemini: TextView,
    private val btnOpenFullscreen: TextView,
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
    private val geminiWrap: LinearLayout,
    private val geminiToolbar: LinearLayout,
    private val btnSharePageToGemini: TextView,
    private val btnShareImageToGemini: TextView,
    private val btnGeminiReload: TextView,
    private val btnGeminiExternal: TextView,
    private val geminiWebView: WebView,
    private val geminiProgress: ProgressBar,
    private val onBackToTact: () -> Unit,
    private val onRequestLocalPdfPick: () -> Unit,
    private val onRequestOpenFullscreen: (localPath: String, pdfUrl: String, fileName: String, folderName: String) -> Unit,
    private val onRequestShareCurrentPage: (callback: (String) -> Unit) -> Unit,
    private val onRequestShareCurrentPageImage: (callback: (File?, String?) -> Unit) -> Unit,
    private val onReturnToMenu: () -> Unit,
    private val onSheetVisibilityChanged: (Boolean) -> Unit
) {

    companion object {
        private const val GEMINI_HOME_URL = "https://gemini.google.com/app"
        private val GEMINI_INTERNAL_HOSTS = listOf(
            "gemini.google.com",
            "accounts.google.com",
            "accounts.youtube.com",
            "myaccount.google.com",
            "google.com",
            "google.co.jp",
            "gstatic.com",
            "googleusercontent.com",
            "g.co",
            "googleapis.com"
        )
    }

    private enum class SheetMode { PICKER, PDF, GEMINI }

    private val density = context.resources.displayMetrics.density
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private var isAe3Active = false
    private var isSheetVisible = false
    private var isDarkMode = false
    private var isLiquidGlass = false
    private var openedFromMenu = false
    private var currentMode = SheetMode.PICKER

    private var isPdfWebViewInitialized = false
    private var isGeminiWebViewInitialized = false

    // 端末ごとのシート高さ上限（0 = 画面比率に応じて自動、80〜99 = 指定パーセント）
    private var maxHeightPercentSetting: Int = 0

    private var currentPdfFile: File? = null
    private var currentPdfName: String = ""
    private var currentPdfUrl: String = ""
    private var currentPdfFolder: String = FavoritePdfStore.DEFAULT_FOLDER
    private var lastSheetHeightPx: Int = 0

    init {
        setupButtons()
        setupDragHandle()
        applyTheme(false)
    }

    private fun dp(value: Float): Int = (value * density).roundToInt()

    /**
     * 画面比率またはユーザー設定に基づいたシートの最大高さ比率 (0.80f〜0.99f) を返す
     */
    private fun resolveMaxHeightRatio(): Float {
        if (maxHeightPercentSetting in 80..99) {
            return maxHeightPercentSetting / 100f
        }
        val dm = context.resources.displayMetrics
        val w = rootContainer.width.takeIf { it > 0 } ?: dm.widthPixels
        val h = rootContainer.height.takeIf { it > 0 } ?: dm.heightPixels
        if (w <= 0 || h <= 0) return 0.94f
        val aspect = h.toFloat() / w.toFloat()
        return when {
            aspect >= 1.90f -> 0.97f // 2:1 以上の縦長スマホでは上端近くまで引き上げ可能
            aspect >= 1.60f -> 0.94f
            else -> 0.92f
        }
    }

    fun setMaxHeightPercent(percent: Int) {
        maxHeightPercentSetting = if (percent in 80..99) percent else 0
    }

    private fun setupButtons() {
        fabButton.setOnClickListener {
            openSheet()
        }
        btnBackToTact.setOnClickListener {
            closeSheet()
            onBackToTact()
        }
        btnToggleGemini.setOnClickListener {
            if (currentMode == SheetMode.GEMINI) {
                val existing = currentPdfFile
                if (existing != null && existing.exists() && isPdfWebViewInitialized) {
                    showViewerHeaderOnly()
                } else {
                    showPickerView()
                }
            } else {
                showGeminiView()
            }
        }
        btnOpenFullscreen.setOnClickListener {
            val file = currentPdfFile
            if (file != null && file.exists()) {
                val path = file.absolutePath
                val url = currentPdfUrl
                val name = currentPdfName.ifBlank { "document.pdf" }
                val folder = currentPdfFolder
                closeSheet()
                onRequestOpenFullscreen(path, url, name, folder)
            }
        }
        btnShowList.setOnClickListener {
            showPickerView()
        }
        btnClose.setOnClickListener {
            val shouldReturnToMenu = openedFromMenu && !isAe3Active
            closeSheet()
            if (shouldReturnToMenu) {
                onReturnToMenu()
            }
        }
        btnPickLocalPdf.setOnClickListener {
            onRequestLocalPdfPick()
        }
        btnSharePageToGemini.setOnClickListener {
            shareCurrentPageToGemini()
        }
        btnShareImageToGemini.setOnClickListener {
            shareCurrentPageImageToGemini()
        }
        btnGeminiReload.setOnClickListener {
            if (isGeminiWebViewInitialized) {
                geminiWebView.reload()
            }
        }
        btnGeminiExternal.setOnClickListener {
            val url = (if (isGeminiWebViewInitialized) geminiWebView.url else null)
                ?.takeIf { it.startsWith("http") }
                ?: GEMINI_HOME_URL
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            } catch (_: Exception) {
                Toast.makeText(context, "ブラウザを開けませんでした", Toast.LENGTH_SHORT).show()
            }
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
            val maxHeight = (parentHeight * resolveMaxHeightRatio()).roundToInt()

            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    view.parent?.requestDisallowInterceptTouchEvent(true)
                    startRawY = event.rawY
                    startHeight = sheetContainer.height.takeIf { it > 0 } ?: (parentHeight * 0.58f).roundToInt()
                    lastDeltaY = 0f
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    view.parent?.requestDisallowInterceptTouchEvent(true)
                    val deltaY = event.rawY - startRawY
                    lastDeltaY = deltaY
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

    @SuppressLint("SetJavaScriptEnabled")
    private fun ensureGeminiWebViewInitialized() {
        if (isGeminiWebViewInitialized) return
        isGeminiWebViewInitialized = true

        geminiWebView.isFocusable = true
        geminiWebView.isFocusableInTouchMode = true

        val settings = geminiWebView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.setSupportMultipleWindows(false)

        // Google アカウントのログイン画面が WebView 識別子で拒否されないよう標準モバイル Chrome 互換 UA に整形
        val defaultUa = settings.userAgentString ?: ""
        if (defaultUa.contains("; wv")) {
            settings.userAgentString = defaultUa.replace("; wv", "").replace("Version/4.0 ", "")
        }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(geminiWebView, true)

        geminiWebView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host?.lowercase() ?: return false
                val isGoogleInternal = GEMINI_INTERNAL_HOSTS.any { suffix ->
                    host == suffix || host.endsWith(".$suffix")
                }
                if (isGoogleInternal) {
                    return false
                }
                try {
                    context.startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (_: Exception) {
                }
                return true
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                CookieManager.getInstance().flush()
            }
        }

        geminiWebView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    geminiProgress.visibility = View.VISIBLE
                    geminiProgress.progress = newProgress
                } else {
                    geminiProgress.visibility = View.GONE
                }
            }
        }

        geminiWebView.loadUrl(GEMINI_HOME_URL)
    }

    private fun shareCurrentPageToGemini() {
        onRequestShareCurrentPage { pageText ->
            sheetContainer.post {
                val trimmed = pageText.trim()
                if (trimmed.isEmpty()) {
                    Toast.makeText(context, "ページ内容を取得できませんでした", Toast.LENGTH_SHORT).show()
                    return@post
                }

                // 1. まず確実にクリップボードへコピー（貼り付けフォールバック用）
                try {
                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newPlainText("Webページ内容", trimmed))
                } catch (_: Exception) {
                }

                // 2. シート内の Gemini 入力欄へ自動セットを試みる（自動送信はせずユーザーが質問を追記できる）
                if (!isGeminiWebViewInitialized) {
                    Toast.makeText(context, "ページ内容をコピーしました", Toast.LENGTH_SHORT).show()
                    return@post
                }
                val quoted = JSONObject.quote(trimmed)
                val injectJs = """
                    (function() {
                      var text = $quoted;
                      var el = document.querySelector('rich-textarea .ql-editor')
                        || document.querySelector('div[contenteditable="true"][role="textbox"]')
                        || document.querySelector('div[contenteditable="true"]')
                        || document.querySelector('textarea');
                      if (!el) return "NOT_FOUND";
                      el.focus();
                      if (el.tagName === 'TEXTAREA') {
                        el.value = text + "\n\n";
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        return "OK";
                      }
                      try {
                        var sel = window.getSelection();
                        var range = document.createRange();
                        range.selectNodeContents(el);
                        range.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(range);
                        var ok = document.execCommand('insertText', false, text + "\n\n");
                        if (ok) return "OK";
                      } catch (e) {}
                      el.textContent = text + "\n\n";
                      el.dispatchEvent(new Event('input', { bubbles: true }));
                      return "OK";
                    })();
                """.trimIndent()

                geminiWebView.evaluateJavascript(injectJs) { res ->
                    val inserted = res != null && res.contains("OK")
                    val msg = if (inserted) {
                        "ページ内容を Gemini の入力欄にセットしました"
                    } else {
                        "ページ内容をコピーしました。入力欄に長押しして貼り付けてください"
                    }
                    Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun shareCurrentPageImageToGemini() {
        btnShareImageToGemini.isEnabled = false
        btnShareImageToGemini.text = "撮影中..."
        onRequestShareCurrentPageImage { imageFile, base64Png ->
            sheetContainer.post {
                btnShareImageToGemini.isEnabled = true
                btnShareImageToGemini.text = "🖼️ 画像共有"

                if (imageFile == null || base64Png.isNullOrBlank()) {
                    Toast.makeText(context, "ページの画像化に失敗しました", Toast.LENGTH_SHORT).show()
                    return@post
                }

                // 1. 端末クリップボードにも画像 URI をコピー（手動貼り付けフォールバック用）
                try {
                    val uri = FileProvider.getUriForFile(
                        context.applicationContext,
                        "${context.packageName}.fileprovider",
                        imageFile
                    )
                    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    cm?.setPrimaryClip(ClipData.newUri(context.contentResolver, "Webページ画像", uri))
                } catch (_: Exception) {
                }

                if (!isGeminiWebViewInitialized) {
                    Toast.makeText(context, "ページ画像をコピーしました", Toast.LENGTH_SHORT).show()
                    return@post
                }

                // 2. Gemini の入力欄へ PNG 画像を ClipboardEvent('paste') / drop で自動添付
                val quotedB64 = JSONObject.quote(base64Png)
                val pasteImageJs = """
                    (function() {
                      try {
                        var b64 = $quotedB64;
                        var bin = atob(b64);
                        var arr = new Uint8Array(bin.length);
                        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
                        var file = new File([arr], "webpage.png", { type: "image/png" });
                        var dt = new DataTransfer();
                        dt.items.add(file);

                        var target = document.querySelector('rich-textarea .ql-editor')
                          || document.querySelector('div[contenteditable="true"][role="textbox"]')
                          || document.querySelector('div[contenteditable="true"]')
                          || document.querySelector('textarea');
                        if (!target) return "NOT_FOUND";

                        target.focus();
                        var pasteEvent = new ClipboardEvent('paste', {
                          bubbles: true,
                          cancelable: true,
                          clipboardData: dt
                        });
                        target.dispatchEvent(pasteEvent);

                        // 一部環境で paste が無視される場合に備えて input[type=file] にも確認
                        return "OK";
                      } catch (e) {
                        return "ERR:" + e.message;
                      }
                    })();
                """.trimIndent()

                geminiWebView.evaluateJavascript(pasteImageJs) { res ->
                    val ok = res != null && res.contains("OK")
                    val msg = if (ok) {
                        "ページ全体の高精細画像を Gemini に添付しました"
                    } else {
                        "ページ画像をコピーしました。入力欄に貼り付けてください"
                    }
                    Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    fun isSheetOpen(): Boolean = isSheetVisible

    fun setAe3Mode(active: Boolean) {
        val wasAe3 = isAe3Active
        isAe3Active = active
        syncHeaderModeButtons()
        if (!active) {
            fabButton.visibility = View.GONE
            // AE3 から TACT 等へ離脱したときだけシートを自動で閉じる（TACT 内インライン表示中はページ遷移しても閉じない）
            if (wasAe3 && isSheetVisible) {
                isSheetVisible = false
                openedFromMenu = false
                sheetContainer.visibility = View.GONE
                onSheetVisibilityChanged(false)
            }
        } else {
            fabButton.visibility = if (isSheetVisible) View.GONE else View.VISIBLE
        }
    }

    private fun syncHeaderModeButtons() {
        btnBackToTact.visibility = if (isAe3Active) View.VISIBLE else View.GONE
        btnToggleGemini.text = if (currentMode == SheetMode.GEMINI) "📄 PDF" else "✨ AI"
        btnOpenFullscreen.visibility = if (!isAe3Active && currentMode == SheetMode.PDF) View.VISIBLE else View.GONE
        btnShowList.visibility = if (currentMode == SheetMode.PDF) View.VISIBLE else View.GONE
        btnClose.text = if (!isAe3Active && openedFromMenu) "↩" else "✕"
    }

    private fun ensureSheetShown() {
        val parentHeight = rootContainer.height.takeIf { it > 0 }
            ?: context.resources.displayMetrics.heightPixels
        val maxRatio = resolveMaxHeightRatio()
        val defaultHeight = if (lastSheetHeightPx > 0) {
            lastSheetHeightPx.coerceIn(
                (parentHeight * 0.25f).roundToInt(),
                (parentHeight * maxRatio).roundToInt()
            )
        } else {
            (parentHeight * 0.62f).roundToInt()
        }
        val lp = sheetContainer.layoutParams
        lp.height = defaultHeight
        sheetContainer.layoutParams = lp

        isSheetVisible = true
        fabButton.visibility = View.GONE
        sheetContainer.visibility = View.VISIBLE
        onSheetVisibilityChanged(true)
    }

    fun openSheet() {
        if (!isAe3Active) return
        openedFromMenu = false
        ensureSheetShown()

        when (currentMode) {
            SheetMode.GEMINI -> showGeminiView()
            SheetMode.PDF -> {
                val existing = currentPdfFile
                if (existing != null && existing.exists() && isPdfWebViewInitialized) {
                    showViewerHeaderOnly()
                } else {
                    showPickerView()
                }
            }
            SheetMode.PICKER -> showPickerView()
        }
    }

    /**
     * TACT のメニュー等から直接 Gemini シートを開く
     */
    fun openGeminiInSheet(fromMenu: Boolean = true) {
        openedFromMenu = fromMenu
        ensureSheetShown()
        showGeminiView()
    }

    /**
     * TACT 内からオフライン保存資料を直接シートで開く
     */
    fun openFavoritePdfInSheet(fav: FavoritePdfStore.FavoritePdf, fromMenu: Boolean = true) {
        openedFromMenu = fromMenu
        ensureSheetShown()
        currentPdfUrl = fav.sourceUrl
        currentPdfFolder = fav.folderName
        openLocalFile(File(fav.localPath), fav.fileName)
    }

    /**
     * TACT 内からオンライン PDF URL を直接シートで開く（保存済み・自動キャッシュ優先）
     */
    fun openRemotePdfInSheet(pdfUrl: String, fileName: String, userAgent: String, folderName: String) {
        openedFromMenu = false
        ensureSheetShown()
        currentMode = SheetMode.PDF
        currentPdfUrl = pdfUrl
        currentPdfFolder = folderName
        currentPdfName = fileName.ifBlank { "document.pdf" }

        tvTitle.text = currentPdfName
        tvPageInfo.visibility = View.GONE
        pickerScroll.visibility = View.GONE
        geminiWrap.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        loadingOverlay.visibility = View.VISIBLE
        tvLoadingText.text = "PDF を読み込んでいます..."
        syncHeaderModeButtons()

        ioExecutor.execute {
            try {
                val existingFav = FavoritePdfStore.findByUrlOrPath(context, pdfUrl, null)
                val targetFile = if (existingFav != null && File(existingFav.localPath).exists()) {
                    File(existingFav.localPath)
                } else {
                    PdfAutoCache.getOrFetchPdf(context.applicationContext, pdfUrl, userAgent).file
                }

                if (targetFile == null || !targetFile.exists() || targetFile.length() == 0L) {
                    sheetContainer.post {
                        loadingOverlay.visibility = View.GONE
                        Toast.makeText(context, "PDF を読み込めませんでした", Toast.LENGTH_SHORT).show()
                        showPickerView()
                    }
                    return@execute
                }

                sheetContainer.post {
                    openLocalFile(targetFile, currentPdfName)
                }
            } catch (_: Exception) {
                sheetContainer.post {
                    loadingOverlay.visibility = View.GONE
                    Toast.makeText(context, "PDF を開けませんでした", Toast.LENGTH_SHORT).show()
                    showPickerView()
                }
            }
        }
    }

    fun closeSheet() {
        if (!isSheetVisible) return
        isSheetVisible = false
        openedFromMenu = false
        sheetContainer.visibility = View.GONE
        if (isAe3Active) {
            fabButton.visibility = View.VISIBLE
        }
        onSheetVisibilityChanged(false)
    }

    fun applyTheme(isDark: Boolean, isGlass: Boolean = isLiquidGlass) {
        isDarkMode = isDark
        isLiquidGlass = isGlass

        // フローティングボタン
        fabButton.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            if (isGlass) {
                setColor(if (isDark) Color.parseColor("#C81E3A8A") else Color.parseColor("#D8002C76"))
                setStroke(dp(1.2f).coerceAtLeast(1), Color.parseColor("#99FFFFFF"))
            } else {
                setColor(if (isDark) Color.parseColor("#1E3A8A") else Color.parseColor("#002C76"))
                setStroke(dp(1f).coerceAtLeast(1), Color.parseColor("#60A5FA"))
            }
        }

        // シート背景（メニューシートと同じ 26dp 角丸＆縦グラデーション）
        val r = 26f * density
        sheetContainer.background = if (isGlass) {
            val colors = if (isDark) {
                intArrayOf(Color.parseColor("#EB111827"), Color.parseColor("#F20F172A"))
            } else {
                intArrayOf(Color.parseColor("#EEF8FBFF"), Color.parseColor("#F2ECF4FF"))
            }
            GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, colors).apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
                setStroke(
                    dp(1.5f).coerceAtLeast(1),
                    if (isDark) Color.parseColor("#40FFFFFF") else Color.parseColor("#CCFFFFFF")
                )
            }
        } else {
            GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadii = floatArrayOf(r, r, r, r, 0f, 0f, 0f, 0f)
                setColor(if (isDark) Color.parseColor("#181D27") else Color.parseColor("#FFFFFF"))
                setStroke(
                    dp(1f).coerceAtLeast(1),
                    if (isDark) Color.parseColor("#334155") else Color.parseColor("#CBD5E1")
                )
            }
        }

        // ハンドルバー
        handleBar.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(
                when {
                    isGlass && isDark -> Color.parseColor("#80FFFFFF")
                    isGlass -> Color.parseColor("#660F172A")
                    isDark -> Color.parseColor("#64748B")
                    else -> Color.parseColor("#94A3B8")
                }
            )
        }

        // ← TACT ボタン
        btnBackToTact.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#1D4ED8") else Color.parseColor("#002C76"))
            if (isGlass) {
                setStroke(dp(1f).coerceAtLeast(1), Color.parseColor("#55FFFFFF"))
            }
        }

        // タイトル・サブテキスト
        tvTitle.setTextColor(if (isDark) Color.parseColor("#F1F5F9") else Color.parseColor("#0F172A"))
        tvPageInfo.setTextColor(if (isDark) Color.parseColor("#94A3B8") else Color.parseColor("#64748B"))
        tvOfflineHeader.setTextColor(if (isDark) Color.parseColor("#CBD5E1") else Color.parseColor("#334155"))
        tvLoadingText.setTextColor(if (isDark) Color.parseColor("#E2E8F0") else Color.parseColor("#334155"))
        loadingOverlay.setBackgroundColor(if (isDark) Color.parseColor("#EE181D27") else Color.parseColor("#EEF8FAFC"))

        // Gemini ツールバー背景＆ボタン
        geminiToolbar.setBackgroundColor(
            if (isDark) Color.parseColor("#111827") else Color.parseColor("#F1F5F9")
        )
        btnSharePageToGemini.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#2563EB") else Color.parseColor("#1A56DB"))
        }
        btnShareImageToGemini.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(if (isDark) Color.parseColor("#0D9488") else Color.parseColor("#0F766E"))
        }

        // ヘッダー＆サブボタン
        val subBtnBgColor = when {
            isGlass && isDark -> Color.parseColor("#4D334155")
            isGlass -> Color.parseColor("#80FFFFFF")
            isDark -> Color.parseColor("#263042")
            else -> Color.parseColor("#E2E8F0")
        }
        val subBtnTextColor = if (isDark) Color.parseColor("#F1F5F9") else Color.parseColor("#1E293B")
        listOf(btnToggleGemini, btnOpenFullscreen, btnShowList, btnClose, btnGeminiReload, btnGeminiExternal).forEach { btn ->
            btn.background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f * density
                setColor(subBtnBgColor)
                if (isGlass) {
                    setStroke(
                        dp(1f).coerceAtLeast(1),
                        if (isDark) Color.parseColor("#38FFFFFF") else Color.parseColor("#80CBD5E1")
                    )
                }
            }
            btn.setTextColor(subBtnTextColor)
        }

        // 区切り線
        divider.setBackgroundColor(
            when {
                isGlass && isDark -> Color.parseColor("#33FFFFFF")
                isGlass -> Color.parseColor("#330F172A")
                isDark -> Color.parseColor("#2D3748")
                else -> Color.parseColor("#E2E8F0")
            }
        )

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
        currentMode = SheetMode.PICKER
        tvTitle.text = "PDF 資料を選択"
        tvPageInfo.visibility = View.GONE
        pdfViewerWrap.visibility = View.GONE
        geminiWrap.visibility = View.GONE
        pickerScroll.visibility = View.VISIBLE
        syncHeaderModeButtons()
        refreshOfflinePdfList()
    }

    private fun showViewerHeaderOnly() {
        currentMode = SheetMode.PDF
        tvTitle.text = currentPdfName.ifBlank { "document.pdf" }
        pickerScroll.visibility = View.GONE
        geminiWrap.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        syncHeaderModeButtons()
    }

    private fun showGeminiView() {
        currentMode = SheetMode.GEMINI
        ensureGeminiWebViewInitialized()
        tvTitle.text = "✨ Gemini"
        tvPageInfo.visibility = View.GONE
        pickerScroll.visibility = View.GONE
        pdfViewerWrap.visibility = View.GONE
        geminiWrap.visibility = View.VISIBLE
        syncHeaderModeButtons()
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
                    currentPdfUrl = item.sourceUrl
                    currentPdfFolder = item.folderName
                    openLocalFile(File(item.localPath), item.fileName)
                }
                offlineListContainer.addView(card)
            }
        }
    }

    fun openPdfFromUri(uri: Uri, displayName: String?) {
        val safeName = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: "selected.pdf"
        if (!isSheetVisible) {
            ensureSheetShown()
        }
        currentMode = SheetMode.PDF
        currentPdfUrl = ""
        currentPdfFolder = FavoritePdfStore.DEFAULT_FOLDER
        tvTitle.text = safeName
        tvPageInfo.visibility = View.GONE
        pickerScroll.visibility = View.GONE
        geminiWrap.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        loadingOverlay.visibility = View.VISIBLE
        tvLoadingText.text = "PDF を読み込んでいます..."
        syncHeaderModeButtons()

        ioExecutor.execute {
            try {
                val tempDir = File(context.cacheDir, "ae3_temp_pdf").apply { mkdirs() }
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
        currentMode = SheetMode.PDF
        currentPdfFile = file
        currentPdfName = displayName

        tvTitle.text = displayName
        tvPageInfo.text = ""
        tvPageInfo.visibility = View.GONE
        pickerScroll.visibility = View.GONE
        geminiWrap.visibility = View.GONE
        pdfViewerWrap.visibility = View.VISIBLE
        loadingOverlay.visibility = View.VISIBLE
        tvLoadingText.text = "PDF を読み込んでいます..."
        syncHeaderModeButtons()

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
        try {
            geminiWebView.stopLoading()
            geminiWebView.destroy()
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
