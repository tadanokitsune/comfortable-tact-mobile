package jp.thers.comfortabletact

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.util.Base64
import java.io.ByteArrayOutputStream
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.io.FileOutputStream

/**
 * Comfortable TACT Mobile メインアクティビティ
 *
 * 東海国立大学機構 TACT (https://tact.ac.thers.ac.jp) のモバイルレスポンシブ表示を
 * WebView で読み込み、ページ完了時に assets/comfortable-tact.js を自動注入します。
 * JS ブリッジ経由で未完了課題の締切リマインド通知を自動スケジュールします。
 */
class MainActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_TARGET_URL = "extra_target_url"
        private const val TACT_HOME_URL = "https://tact.ac.thers.ac.jp/portal"
        private const val TACT_HOST = "tact.ac.thers.ac.jp"
        private const val PREFS_UI = "ctm_ui_prefs"
        private const val KEY_DARK_ACTIVE = "dark_theme_active"
        private const val KEY_LIQUID_GLASS = "liquid_glass_active"
        private const val KEY_TACT_PDF_IN_SHEET = "tact_pdf_in_sheet"
        private const val KEY_SHEET_MAX_HEIGHT_PCT = "sheet_max_height_pct"

        // SSO 認証・大学関連ドメインは WebView 内でそのまま遷移させる
        private val INTERNAL_HOST_SUFFIXES = listOf(
            "thers.ac.jp",
            "nagoya-u.ac.jp",
            "gifu-u.ac.jp",
            "ae3.nagoya",
            "microsoftonline.com",
            "microsoft.com",
            "msauth.net",
            "msftauth.net",
            "live.com"
        )
    }

    private lateinit var webView: WebView
    private lateinit var swipeRefresh: SwipeRefreshLayout
    private lateinit var progressBar: ProgressBar
    private lateinit var backToTactButton: TextView
    private lateinit var ae3PdfSheetController: Ae3PdfSheetController

    private var injectedScriptCache: String? = null
    private var earlyInjectedUrl: String? = null
    private var lastTactUrl: String = TACT_HOME_URL
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var documentStartDarkScript: ScriptHandler? = null
    private var lastScheduledCount: Int = 0
    private var isWebOverlayOpen: Boolean = false
    private var pendingLocalPdfFolder: String = FavoritePdfStore.DEFAULT_FOLDER
    private val siteNameMap = mutableMapOf<String, String>()
    private val pdfSaveExecutor = java.util.concurrent.Executors.newFixedThreadPool(2)

    // 課題ファイル提出用のファイル選択ランチャー
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = fileUploadCallback
        fileUploadCallback = null

        val rawUris = extractSelectedUris(result.resultCode, result.data)
        if (callback == null) {
            // 外部ファイルアプリ起動中に Activity が再生成された場合
            if (rawUris.isNotEmpty()) {
                Toast.makeText(
                    this,
                    "画面が再読み込みされたため添付が中断されました。もう一度ファイルを選択してください",
                    Toast.LENGTH_LONG
                ).show()
            }
            return@registerForActivityResult
        }

        if (rawUris.isEmpty()) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        // Google Drive や外部ファイルアプリの content:// URI は権限切れや読み込み失敗で
        // 添付できずリロードされることがあるため、アプリ内キャッシュへ一時コピーして安全に渡す
        pdfSaveExecutor.execute {
            val stagedUris = stageUploadFilesToCache(rawUris)
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    callback.onReceiveValue(stagedUris.toTypedArray())
                }
            }
        }
    }

    // 端末内 PDF をオフライン保存資料へ取り込むためのファイル選択ランチャー
    private val localPdfImportLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = extractSelectedUris(result.resultCode, result.data)
        if (uris.isEmpty()) return@registerForActivityResult
        val targetFolder = pendingLocalPdfFolder
        Toast.makeText(this, "PDF を取り込んでいます...", Toast.LENGTH_SHORT).show()
        pdfSaveExecutor.execute {
            var successCount = 0
            var failCount = 0
            var lastError = ""
            for (uri in uris) {
                val displayName = queryDisplayName(uri)
                val res = FavoritePdfStore.importFromUri(
                    context = applicationContext,
                    uri = uri,
                    displayName = displayName,
                    folderName = targetFolder
                )
                if (res.success) {
                    successCount++
                } else {
                    failCount++
                    lastError = res.message
                }
            }
            runOnUiThread {
                val msg = when {
                    successCount > 0 && failCount == 0 ->
                        "${successCount}件の PDF を「$targetFolder」に追加しました"
                    successCount > 0 && failCount > 0 ->
                        "${successCount}件を追加、${failCount}件は取り込めませんでした（PDF のみ対応）"
                    else ->
                        lastError.ifBlank { "PDF を取り込めませんでした" }
                }
                Toast.makeText(this@MainActivity, msg, Toast.LENGTH_LONG).show()
                if (!isFinishing && !isDestroyed) {
                    webView.evaluateJavascript(
                        "window.__CTM_ON_LOCAL_PDF_IMPORTED__ && window.__CTM_ON_LOCAL_PDF_IMPORTED__();",
                        null
                    )
                }
            }
        }
    }

    // AE3 シート内に端末 PDF を直接開くためのファイル選択ランチャー
    private val ae3LocalPdfLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uri = extractSelectedUris(result.resultCode, result.data).firstOrNull()
            ?: return@registerForActivityResult
        if (::ae3PdfSheetController.isInitialized) {
            ae3PdfSheetController.openPdfFromUri(uri, queryDisplayName(uri))
        }
    }

    // Android 13+ 通知権限リクエストランチャー
    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            Toast.makeText(this, "締切リマインド通知が有効になりました", Toast.LENGTH_SHORT).show()
        } else {
            Toast.makeText(this, "通知がオフになっています（通知設定タブからいつでも許可できます）", Toast.LENGTH_SHORT).show()
        }
        notifyWebPermissionChanged()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        swipeRefresh = findViewById(R.id.swipeRefresh)
        progressBar = findViewById(R.id.progressBar)
        backToTactButton = findViewById(R.id.backToTactButton)

        setupBackToTactButton()
        setupAe3PdfSheet()

        ReminderWorker.ensureNotificationChannel(this)
        ReminderScheduler.ensurePeriodicBackgroundSync(this)
        requestNotificationPermissionIfNeeded()

        setupWebView()
        setupSwipeRefresh()
        setupBackNavigation()

        val targetUrl = intent?.getStringExtra(EXTRA_TARGET_URL)
        if (!targetUrl.isNullOrBlank()) {
            // 一度消費した通知・ウィジェット遷移先 URL を消しておき、再生成時の意図しないリロードを防止
            intent?.removeExtra(EXTRA_TARGET_URL)
        }
        if (savedInstanceState != null && targetUrl.isNullOrBlank()) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(if (!targetUrl.isNullOrBlank()) targetUrl else TACT_HOME_URL)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val targetUrl = intent.getStringExtra(EXTRA_TARGET_URL)
        if (!targetUrl.isNullOrBlank()) {
            webView.loadUrl(targetUrl)
        }
    }

    override fun onResume() {
        super.onResume()
        notifyWebPermissionChanged()
    }

    private fun isNotificationPermissionGranted(): Boolean {
        val osEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val runtimeGranted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            return osEnabled && runtimeGranted
        }
        return osEnabled
    }

    private fun notifyWebPermissionChanged() {
        if (!::webView.isInitialized) return
        webView.post {
            webView.evaluateJavascript(
                "window.__CTM_ON_PERMISSION_CHANGED__ && window.__CTM_ON_PERMISSION_CHANGED__();",
                null
            )
        }
    }

    private fun openAppNotificationSettings() {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            }
        } else {
            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", packageName, null)
            }
        }
        try {
            startActivity(intent)
        } catch (_: Exception) {
            Toast.makeText(this, "端末の設定から通知をオンにしてください", Toast.LENGTH_SHORT).show()
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.builtInZoomControls = true
        settings.displayZoomControls = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW

        // JS からネイティブ通知スケジューラを呼び出すブリッジを登録
        webView.addJavascriptInterface(AndroidTactBridge(), "AndroidTactBridge")
        applyWebViewBackgroundForTheme()

        // 外部ファイルアプリ起動中に裏側の WebView レンダラーが優先度低下で強制終了・リロードされるのを防止
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }

        // SSO 認証セッションを維持するため Cookie を有効化
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val cached = StaticAssetCache.interceptOrFetch(applicationContext, request)
                if (cached != null) return cached
                return super.shouldInterceptRequest(view, request)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host?.lowercase() ?: return false
                val isInternal = INTERNAL_HOST_SUFFIXES.any { suffix ->
                    host == suffix || host.endsWith(".$suffix")
                }
                if (isInternal) {
                    val path = uri.path ?: ""
                    if (path.endsWith(".pdf", ignoreCase = true)) {
                        val guessedName = Uri.decode(uri.lastPathSegment ?: "document.pdf")
                        openPdfViewer(uri.toString(), guessedName, webView.settings.userAgentString)
                        return true
                    }
                    return false
                }
                // 外部リンクは標準ブラウザで開く
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, uri))
                } catch (_: Exception) {
                    Toast.makeText(this@MainActivity, "外部リンクを開けませんでした", Toast.LENGTH_SHORT).show()
                }
                return true
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    swipeRefresh.isRefreshing = false
                    showOfflineLibraryPage()
                }
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                earlyInjectedUrl = null
                val isTactPage = url != null && Uri.parse(url).host?.equals(TACT_HOST, ignoreCase = true) == true
                applyWebViewBackgroundForUrl(url)
                updateBackToTactButtonVisibility(url)
                // ダークモード時は TACT ページのみ最初の描画フレームで先行ダーク CSS と iframe ダーク化を当てて白フラッシュを防止
                if (isDarkThemeActive() && isTactPage) {
                    injectEarlyDarkShield(view)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                // ボトムシート等を開いたままページ遷移した場合に引っ張り更新が無効のまま残らないようリセット
                isWebOverlayOpen = false
                syncSwipeRefreshEnabled()
                swipeRefresh.isRefreshing = false
                CookieManager.getInstance().flush()
                applyWebViewBackgroundForUrl(url)
                updateBackToTactButtonVisibility(url)

                // オフライン専用ページでは TACT 用スクリプトを注入しない
                if (url != null && url.contains("/__offline_library__")) {
                    return
                }

                // TACT のページ読み込み完了後にコア JS を注入
                if (url != null && Uri.parse(url).host?.equals(TACT_HOST, ignoreCase = true) == true) {
                    injectComfortableTactScript()
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                if (newProgress in 1..99) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = newProgress
                } else {
                    progressBar.visibility = View.GONE
                }
                // 画像や重いフレームの完了（onPageFinished）を待たず、DOM 構築が進んだ早い段階で 1 回だけ先行注入
                if (newProgress >= 40) {
                    val curUrl = view?.url
                    if (
                        curUrl != null &&
                        curUrl != earlyInjectedUrl &&
                        !curUrl.contains("/__offline_library__") &&
                        Uri.parse(curUrl).host?.equals(TACT_HOST, ignoreCase = true) == true
                    ) {
                        earlyInjectedUrl = curUrl
                        injectComfortableTactScript()
                    }
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    val intent = buildFileChooserIntent(fileChooserParams)
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    try {
                        val fallback = fileChooserParams?.createIntent()
                        if (fallback != null) {
                            fallback.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            fileChooserLauncher.launch(fallback)
                            true
                        } else {
                            fileUploadCallback?.onReceiveValue(null)
                            fileUploadCallback = null
                            false
                        }
                    } catch (_: Exception) {
                        fileUploadCallback?.onReceiveValue(null)
                        fileUploadCallback = null
                        false
                    }
                }
            }
        }

        // 講義資料等のダウンロード処理（PDF はアプリ内ビューアで表示、それ以外は保存）
        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val isPdf = mimeType.equals("application/pdf", ignoreCase = true) ||
                fileName.endsWith(".pdf", ignoreCase = true) ||
                (Uri.parse(url).path?.endsWith(".pdf", ignoreCase = true) == true)

            if (isPdf) {
                openPdfViewer(url, fileName, userAgent)
                return@setDownloadListener
            }

            try {
                val request = DownloadManager.Request(Uri.parse(url))
                val cookie = CookieManager.getInstance().getCookie(url)
                if (!cookie.isNullOrEmpty()) {
                    request.addRequestHeader("Cookie", cookie)
                }
                request.addRequestHeader("User-Agent", userAgent)
                request.setTitle(fileName)
                request.setDescription("TACT からダウンロード中...")
                request.setNotificationVisibility(
                    DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED
                )
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)

                val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                dm.enqueue(request)
                Toast.makeText(this, "ダウンロードを開始しました: $fileName", Toast.LENGTH_SHORT).show()
            } catch (_: Exception) {
                Toast.makeText(this, "ダウンロードに失敗しました", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun showOfflineLibraryPage() {
        val html = """
            <!DOCTYPE html>
            <html lang="ja">
            <head>
              <meta charset="UTF-8" />
              <meta name="viewport" content="width=device-width, initial-scale=1.0" />
              <title>オフライン資料</title>
              <style>
                :root { --bg:#f3f4f6; --card:#ffffff; --text:#111827; --muted:#6b7280; --border:#e5e7eb; --primary:#002c76; }
                @media (prefers-color-scheme: dark) {
                  :root { --bg:#111827; --card:#1f2937; --text:#f3f4f6; --muted:#9ca3af; --border:#374151; --primary:#3b82f6; }
                }
                * { box-sizing: border-box; }
                body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Noto Sans JP", sans-serif; background:var(--bg); color:var(--text); }
                header { background:#002c76; color:#fff; padding:14px 16px; display:flex; align-items:center; justify-content:space-between; gap:10px; position:sticky; top:0; z-index:10; }
                header h1 { margin:0; font-size:16px; font-weight:800; }
                .retry-btn { border:none; border-radius:8px; padding:8px 12px; background:rgba(255,255,255,0.2); color:#fff; font-size:12px; font-weight:700; cursor:pointer; }
                main { padding:14px 14px 28px; }
                .notice { font-size:12px; color:var(--muted); margin:0 0 12px; line-height:1.5; }
                .chips { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:14px; }
                .chip { padding:6px 11px; border-radius:999px; border:1px solid var(--border); background:var(--card); color:var(--text); font-size:12px; font-weight:700; cursor:pointer; }
                .chip.on { background:#1a56db; border-color:#1a56db; color:#fff; }
                .heading { font-size:12px; font-weight:800; color:var(--muted); margin:12px 2px 6px; }
                .card { background:var(--card); border:1px solid var(--border); border-left:5px solid #1a56db; border-radius:12px; padding:12px; margin-bottom:10px; }
                .title { font-size:14px; font-weight:700; color:var(--text); text-decoration:none; display:block; margin-bottom:6px; word-break:break-word; }
                .meta { font-size:11px; color:var(--muted); display:flex; justify-content:space-between; }
                .empty { text-align:center; padding:44px 16px; color:var(--muted); font-size:14px; line-height:1.6; }
              </style>
            </head>
            <body>
              <header>
                <h1>📡 オフライン資料</h1>
                <button class="retry-btn" onclick="window.AndroidTactBridge && window.AndroidTactBridge.reloadTactHome()">再接続する</button>
              </header>
              <main>
                <p class="notice">現在オフラインのため TACT に接続できません。オフライン保存した PDF 資料はそのまま閲覧できます。</p>
                <div id="app"></div>
              </main>
              <script>
                let selected = "__ALL__";
                function fmtSize(b){ if(!b) return ""; if(b<1024) return b+" B"; if(b<1048576) return (b/1024).toFixed(1)+" KB"; return (b/1048576).toFixed(1)+" MB"; }
                function render(){
                  const root = document.getElementById("app");
                  root.innerHTML = "";
                  let list = [];
                  try { list = JSON.parse(window.AndroidTactBridge.getFavoritePdfs() || "[]"); } catch(_) {}
                  if (!list.length) {
                    root.innerHTML = '<div class="empty">オフライン保存された PDF 資料はまだありません。<br>オンライン時に講義資料の「☆」を押して保存しておくと、ここですぐ読めます。</div>';
                    return;
                  }
                  const counts = new Map();
                  list.forEach(it => { const f = (it.folderName || "未分類").trim() || "未分類"; counts.set(f, (counts.get(f)||0)+1); });
                  const folders = Array.from(counts.keys()).sort((a,b) => a==="未分類"?1:b==="未分類"?-1:a.localeCompare(b,"ja"));
                  if (selected !== "__ALL__" && !counts.has(selected)) selected = "__ALL__";

                  const chips = document.createElement("div");
                  chips.className = "chips";
                  const allBtn = document.createElement("button");
                  allBtn.className = "chip" + (selected === "__ALL__" ? " on" : "");
                  allBtn.textContent = "すべて (" + list.length + ")";
                  allBtn.onclick = () => { selected = "__ALL__"; render(); };
                  chips.appendChild(allBtn);
                  folders.forEach(f => {
                    const b = document.createElement("button");
                    b.className = "chip" + (selected === f ? " on" : "");
                    b.textContent = "📁 " + f + " (" + counts.get(f) + ")";
                    b.onclick = () => { selected = f; render(); };
                    chips.appendChild(b);
                  });
                  root.appendChild(chips);

                  const targets = selected === "__ALL__" ? folders : [selected];
                  targets.forEach(f => {
                    const items = list.filter(it => ((it.folderName || "未分類").trim() || "未分類") === f);
                    if (!items.length) return;
                    const h = document.createElement("div");
                    h.className = "heading";
                    h.textContent = "📁 " + f + " (" + items.length + ")";
                    root.appendChild(h);
                    items.forEach(it => {
                      const c = document.createElement("div");
                      c.className = "card";
                      const a = document.createElement("a");
                      a.className = "title";
                      a.href = "#";
                      a.textContent = it.fileName || "document.pdf";
                      a.onclick = (e) => { e.preventDefault(); window.AndroidTactBridge.openFavoritePdf(it.id); };
                      const m = document.createElement("div");
                      m.className = "meta";
                      m.innerHTML = '<span>オフラインPDF</span><span>' + fmtSize(it.sizeBytes) + '</span>';
                      c.appendChild(a);
                      c.appendChild(m);
                      root.appendChild(c);
                    });
                  });
                }
                render();
              </script>
            </body>
            </html>
        """.trimIndent()

        webView.loadDataWithBaseURL(
            "https://tact.ac.thers.ac.jp/__offline_library__",
            html,
            "text/html",
            "UTF-8",
            null
        )
    }

    private fun openPdfViewer(url: String, fileName: String, userAgent: String) {
        val folderName = guessCourseFolderName(url)
        if (isTactPdfInSheetEnabled() && ::ae3PdfSheetController.isInitialized) {
            ae3PdfSheetController.openRemotePdfInSheet(url, fileName, userAgent, folderName)
            return
        }
        val intent = Intent(this, PdfViewerActivity::class.java).apply {
            putExtra(PdfViewerActivity.EXTRA_PDF_URL, url)
            putExtra(PdfViewerActivity.EXTRA_FILE_NAME, fileName)
            putExtra(PdfViewerActivity.EXTRA_USER_AGENT, userAgent)
            putExtra(PdfViewerActivity.EXTRA_FOLDER_NAME, folderName)
        }
        startActivity(intent)
    }

    private fun isTactPdfInSheetEnabled(): Boolean {
        return getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
            .getBoolean(KEY_TACT_PDF_IN_SHEET, false)
    }

    private fun getSavedSheetMaxHeightPercent(): Int {
        return getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
            .getInt(KEY_SHEET_MAX_HEIGHT_PCT, 0)
    }

    private fun guessCourseFolderName(pdfUrl: String): String {
        // 1. PDF URL 内の /group/<siteId>/ または /attachment/<siteId>/ から科目名を探す
        val pdfMatch = Regex("/access/content/(?:group|attachment)/([^/]+)/").find(pdfUrl)
        val pdfSiteId = pdfMatch?.groupValues?.getOrNull(1)
        if (!pdfSiteId.isNullOrBlank()) {
            siteNameMap[pdfSiteId]?.takeIf { it.isNotBlank() }?.let { return it }
        }

        // 2. 現在開いている WebView の URL (/portal/site/<siteId>) から科目名を探す
        val currentUrl = webView.url ?: ""
        val pageMatch = Regex("/portal/site/([^/?#]+)").find(currentUrl)
        val currentSiteId = pageMatch?.groupValues?.getOrNull(1)
        if (!currentSiteId.isNullOrBlank()) {
            siteNameMap[currentSiteId]?.takeIf { it.isNotBlank() }?.let { return it }
        }

        // 3. WebView のページタイトル ("TACT : 講義名 : ツール名") から抽出
        val pageTitle = webView.title ?: ""
        val parts = pageTitle.split(":").map { it.trim() }.filter { it.isNotEmpty() }
        if (parts.size >= 2) {
            val candidate = parts[1]
            if (candidate != "ホーム" && candidate != "Home" && candidate != "概要") {
                return candidate
            }
        }

        return FavoritePdfStore.DEFAULT_FOLDER
    }

    private fun buildEarlyDarkCss(): String {
        return (
            "html,body,#pageBody,#content,.Mrphs-portalWrapper,.Mrphs-mainContent,.Mrphs-pagebody," +
                ".Mrphs-container,.Mrphs-toolBody,.portletBody,#toolMenuWrap,#toolMenu{" +
                "background-color:#12151c!important;background-image:none!important;color:#e5e7eb!important;color-scheme:dark;}" +
                "body header:not(.Mrphs-topHeader),body nav,body main,body section,body article,body aside," +
                "body div:not(.Mrphs-topHeader):not(.Mrphs-headerLogo):not(.Mrphs-headerLogo *)," +
                "body ul,body ol,body li,body dl,body dt,body dd,body table,body caption,body thead,body tbody,body tr,body td,body th,body fieldset,body legend,body iframe,body .breadcrumb,body .panel-heading,body .panel-title,body .well{" +
                "background-color:#181d27!important;background-image:none!important;color:#e5e7eb!important;border-color:#2d3748!important;}" +
                "body button,body input,body select,body textarea,body .btn,body .button{" +
                "background-color:#263042!important;background-image:none!important;color:#f8fafc!important;border-color:#475569!important;}" +
                "body .Mrphs-topHeader button:not([class*=\"count\"]):not([class*=\"badge\"]),body .Mrphs-topHeader .btn:not([class*=\"count\"]):not([class*=\"badge\"]),body .Mrphs-topHeader a:not([class*=\"count\"]):not([class*=\"badge\"]),body .Mrphs-topHeader div:not([class*=\"count\"]):not([class*=\"badge\"]){" +
                "background-color:transparent!important;background-image:none!important;border-color:transparent!important;}" +
                "body a{color:#93c5fd!important;}"
            )
    }

    private fun buildDocumentStartDarkJs(): String {
        val escapedCss = org.json.JSONObject.quote(buildEarlyDarkCss())
        return """
            (function(){
              var css = $escapedCss;
              function apply(){
                var d = document.documentElement;
                if (!d) return false;
                d.classList.add('ctm-page-dark');
                if (!document.getElementById('ctm-early-dark')) {
                  var s = document.createElement('style');
                  s.id = 'ctm-early-dark';
                  s.textContent = css;
                  (document.head || d).appendChild(s);
                }
                return true;
              }
              if (!apply()) {
                var mo = new MutationObserver(function(){
                  if (apply()) mo.disconnect();
                });
                mo.observe(document, { childList: true, subtree: true });
              }
            })();
        """.trimIndent()
    }

    private fun syncDocumentStartDarkScript(isDark: Boolean) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        try {
            if (isDark) {
                if (documentStartDarkScript == null) {
                    documentStartDarkScript = WebViewCompat.addDocumentStartJavaScript(
                        webView,
                        buildDocumentStartDarkJs(),
                        setOf("https://$TACT_HOST")
                    )
                }
            } else {
                documentStartDarkScript?.remove()
                documentStartDarkScript = null
            }
        } catch (_: Exception) {
        }
    }

    private fun injectEarlyDarkShield(view: WebView?) {
        val escapedCss = org.json.JSONObject.quote(buildEarlyDarkCss())
        val js = """
            (function(){
              var d = document.documentElement;
              d.classList.add('ctm-page-dark');
              if (!document.getElementById('ctm-early-dark')) {
                var s = document.createElement('style');
                s.id = 'ctm-early-dark';
                s.textContent = $escapedCss;
                (document.head || d).appendChild(s);
              }
              function darkIframes(){
                var frames = document.querySelectorAll('iframe');
                for (var i = 0; i < frames.length; i++) {
                  try {
                    var fdoc = frames[i].contentDocument;
                    if (fdoc && fdoc.documentElement && !fdoc.getElementById('ctm-iframe-dark-style')) {
                      var fs = fdoc.createElement('style');
                      fs.id = 'ctm-iframe-dark-style';
                      fs.textContent = 'html,body,.portletBody,div,section,article,nav,ul,ol,li,table,tr,td,th{background-color:#1a1f2b!important;background-image:none!important;color:#e5e7eb!important;border-color:#2d3748!important;}a{color:#93c5fd!important;background-color:transparent!important;}.navIntraTool,.navIntraTool li,.navIntraTool li span,.navIntraTool li a,.nav-tabs,.nav-tabs li,.nav-tabs li a{background-color:#263042!important;background-image:none!important;color:#f8fafc!important;border-color:#475569!important;}input,textarea,select,button,.button,.btn{background-color:#263042!important;background-image:none!important;color:#f8fafc!important;border-color:#475569!important;}';
                      (fdoc.head || fdoc.documentElement).appendChild(fs);
                    }
                  } catch(e) {}
                }
              }
              darkIframes();
              document.addEventListener('DOMContentLoaded', darkIframes, { once: true });
            })();
        """.trimIndent()
        view?.evaluateJavascript(js, null)
    }

    private fun injectComfortableTactScript() {
        val script = injectedScriptCache ?: try {
            assets.open("comfortable-tact.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
                .also { injectedScriptCache = it }
        } catch (_: Exception) {
            return
        }
        webView.evaluateJavascript(script, null)
    }

    private fun setupBackToTactButton() {
        val density = resources.displayMetrics.density
        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f * density
            setColor(Color.parseColor("#002C76"))
            setStroke((1f * density).toInt().coerceAtLeast(1), Color.parseColor("#3B82F6"))
        }
        backToTactButton.background = bg
        backToTactButton.setOnClickListener {
            backToTactButton.visibility = View.GONE
            webView.loadUrl(lastTactUrl.ifBlank { TACT_HOME_URL })
        }
    }

    private fun setupAe3PdfSheet() {
        ae3PdfSheetController = Ae3PdfSheetController(
            context = this,
            rootContainer = findViewById(R.id.mainRootContainer),
            fabButton = findViewById(R.id.ae3PdfFab),
            sheetContainer = findViewById(R.id.ae3PdfSheet),
            handleArea = findViewById(R.id.ae3SheetHandleArea),
            handleBar = findViewById(R.id.ae3SheetHandleBar),
            btnBackToTact = findViewById(R.id.ae3BtnBackToTact),
            tvTitle = findViewById(R.id.ae3SheetTitle),
            tvPageInfo = findViewById(R.id.ae3SheetPageInfo),
            btnToggleGemini = findViewById(R.id.ae3BtnToggleGemini),
            btnOpenFullscreen = findViewById(R.id.ae3BtnOpenFullscreen),
            btnShowList = findViewById(R.id.ae3BtnShowList),
            btnClose = findViewById(R.id.ae3BtnClose),
            divider = findViewById(R.id.ae3SheetDivider),
            pickerScroll = findViewById(R.id.ae3PickerScroll),
            btnPickLocalPdf = findViewById(R.id.ae3BtnPickLocalPdf),
            tvOfflineHeader = findViewById(R.id.ae3OfflineHeader),
            offlineListContainer = findViewById(R.id.ae3OfflineListContainer),
            pdfViewerWrap = findViewById(R.id.ae3PdfViewerWrap),
            pdfWebView = findViewById(R.id.ae3PdfWebView),
            loadingOverlay = findViewById(R.id.ae3PdfLoadingOverlay),
            tvLoadingText = findViewById(R.id.ae3PdfLoadingText),
            geminiWrap = findViewById(R.id.ae3GeminiWrap),
            geminiToolbar = findViewById(R.id.ae3GeminiToolbar),
            btnShareImageToGemini = findViewById(R.id.ae3BtnShareImageToGemini),
            btnGeminiReload = findViewById(R.id.ae3BtnGeminiReload),
            btnGeminiExternal = findViewById(R.id.ae3BtnGeminiExternal),
            geminiWebView = findViewById(R.id.ae3GeminiWebView),
            geminiProgress = findViewById(R.id.ae3GeminiProgress),
            onBackToTact = {
                webView.loadUrl(lastTactUrl.ifBlank { TACT_HOME_URL })
            },
            onRequestLocalPdfPick = {
                launchAe3LocalPdfPicker()
            },
            onRequestOpenFullscreen = { localPath, pdfUrl, fileName, folderName ->
                val intent = Intent(this, PdfViewerActivity::class.java).apply {
                    putExtra(PdfViewerActivity.EXTRA_LOCAL_FILE_PATH, localPath)
                    putExtra(PdfViewerActivity.EXTRA_PDF_URL, pdfUrl)
                    putExtra(PdfViewerActivity.EXTRA_FILE_NAME, fileName)
                    putExtra(PdfViewerActivity.EXTRA_FOLDER_NAME, folderName)
                }
                startActivity(intent)
            },
            onRequestShareCurrentPageImages = { callback ->
                captureCurrentPageImagesForGemini(callback)
            },
            onReturnToMenu = {
                webView.evaluateJavascript(
                    "window.__CTM_REOPEN_MENU__ && window.__CTM_REOPEN_MENU__();",
                    null
                )
            },
            onSheetVisibilityChanged = {
                syncSwipeRefreshEnabled()
            }
        )
        ae3PdfSheetController.setMaxHeightPercent(getSavedSheetMaxHeightPercent())
        ae3PdfSheetController.applyTheme(isDarkThemeActive(), isLiquidGlassActive())
    }

    /**
     * 現在開いている WebView ページ全体を、TACT 上部の青いヘッダーバーを除外したうえで
     * 文字がクッキリ読める高解像度 PNG 画像（長ページ時は最大 4 枚へ自動分割）としてキャプチャする
     */
    private fun captureCurrentPageImagesForGemini(callback: (List<File>, List<String>) -> Unit) {
        val viewW = webView.width
        val viewH = webView.height
        if (viewW <= 0 || viewH <= 0) {
            callback(emptyList(), emptyList())
            return
        }

        val savedScrollX = webView.scrollX
        val savedScrollY = webView.scrollY

        // キャプチャ中だけ TACT 上部の青いヘッダーバー、右下ボタン、および AE3 の上下固定バー・内部スクロール制限を CSS で直接解除
        // （AE3 は React がスクロール時に className を再設定するため、要素クラス付与ではなく <style> セレクタで確実に制御する）
        val hideChromeJs = """
            (function(){
              var css = ''
                + '.Mrphs-topHeader,#headerMax,#mastLogin,#ctm-fab,'
                + '[class*="AppHeader"],'
                + '[class*="HeaderView_"],'
                + '[class*="ReadingCombinationQuestionView_SP__fixedNav"],'
                + '[class*="FooterView__footer"]'
                + '{display:none!important;visibility:hidden!important;}'
                + 'html,body,#root,#root>div,[class*="Root__wrapper"],[class*="Player__player_wrapper"],[class*="Player__container"],[class*="Player__container_inner"],[class*="Player__container_inner"]>div,[class*="DisableTextSelectWrapper"]'
                + '{height:auto!important;min-height:100%!important;max-height:none!important;overflow:visible!important;}'
                + '[class*="MainView__main"]{padding-top:12px!important;padding-bottom:24px!important;overflow:visible!important;height:auto!important;}'
                + '[class*="ReadingCombinationQuestionView_SP__combinationContainer"],[class*="combinationContainerWrapper"]{margin-bottom:0!important;overflow:visible!important;height:auto!important;}'
                + '[class*="ReadingCombinationQuestionView_SP__combinationMain"],'
                + '[class*="ReadingCombinationQuestionView_PC__combinationMain"],'
                + '[class*="ReadingCombinationQuestionView_PC__combinationQuestion"],'
                + '.ctm-capture-expand'
                + '{position:static!important;max-height:none!important;height:auto!important;overflow:visible!important;}';
              function applyToDoc(doc) {
                if (!doc) return;
                if (!doc.getElementById('ctm-capture-hide')) {
                  var s = doc.createElement('style');
                  s.id = 'ctm-capture-hide';
                  s.textContent = css;
                  (doc.head || doc.documentElement).appendChild(s);
                }
                // クラス名やインライン style に依存せず、内部スクロール中の全コンテナを動的に検出して一時展開
                try {
                  var nodes = doc.querySelectorAll('body *');
                  for (var ni = 0; ni < nodes.length; ni++) {
                    var el = nodes[ni];
                    if (el.clientHeight > 40 && el.scrollHeight > el.clientHeight + 4) {
                      el.classList.add('ctm-capture-expand');
                    }
                  }
                } catch (e) {}
                try {
                  var frames = doc.querySelectorAll('iframe, frame');
                  for (var i = 0; i < frames.length; i++) {
                    try { if (frames[i].contentDocument) applyToDoc(frames[i].contentDocument); } catch (e) {}
                  }
                } catch (e) {}
              }
              applyToDoc(document);
            })();
        """.trimIndent()
        val restoreChromeJs = """
            (function(){
              function cleanDoc(doc) {
                if (!doc) return;
                var s = doc.getElementById('ctm-capture-hide');
                if (s) s.remove();
                try {
                  var expanded = doc.querySelectorAll('.ctm-capture-expand');
                  for (var ei = 0; ei < expanded.length; ei++) {
                    expanded[ei].classList.remove('ctm-capture-expand');
                  }
                } catch (e) {}
                try {
                  var frames = doc.querySelectorAll('iframe, frame');
                  for (var i = 0; i < frames.length; i++) {
                    try { if (frames[i].contentDocument) cleanDoc(frames[i].contentDocument); } catch (e) {}
                  }
                } catch (e) {}
              }
              cleanDoc(document);
            })();
        """.trimIndent()

        webView.evaluateJavascript(hideChromeJs, null)

        // レイアウト再計算を待ってから JS で正確なページ全高（scrollHeight）を測り、1 枚あたり最大 1.5 画面分ごとに分割キャプチャ
        webView.postDelayed({
            if (isFinishing || isDestroyed) {
                webView.evaluateJavascript(restoreChromeJs, null)
                callback(emptyList(), emptyList())
                return@postDelayed
            }

            webView.evaluateJavascript(
                "(function(){var iw=window.innerWidth||document.documentElement.clientWidth||390;var sh=Math.max(document.documentElement?document.documentElement.scrollHeight:0, document.body?document.body.scrollHeight:0, document.getElementById('root')?document.getElementById('root').scrollHeight:0);return sh + ',' + iw;})();"
            ) { rawHeightStr ->
                if (isFinishing || isDestroyed) {
                    webView.evaluateJavascript(restoreChromeJs, null)
                    callback(emptyList(), emptyList())
                    return@evaluateJavascript
                }

                val cleaned = rawHeightStr?.trim()?.trim('"') ?: ""
                val parts = cleaned.split(",")
                val jsCssHeight = parts.getOrNull(0)?.toFloatOrNull() ?: 0f
                val jsCssWidth = parts.getOrNull(1)?.toFloatOrNull()?.takeIf { it > 0f } ?: 0f
                val cssToPx = if (jsCssWidth > 0f) {
                    viewW.toFloat() / jsCssWidth
                } else {
                    resources.displayMetrics.density
                }
                val measuredTotalH = maxOf(
                    (jsCssHeight * cssToPx).toInt(),
                    (webView.contentHeight * cssToPx).toInt(),
                    viewH
                )
                // 1 枚あたり最大 1.5 画面分（縦長になりすぎて Gemini 側で文字潰れするのを防止）、最大 5 枚（7.5 画面分）
                val chunkMaxH = (viewH * 1.5f).toInt().coerceAtLeast(viewH)
                val targetTotalH = measuredTotalH.coerceAtMost(chunkMaxH * 5)
                // 端末ネイティブ解像度をそのまま維持（最大 1440px 幅まで等倍）
                val outScale = if (viewW > 1440) 1440f / viewW.toFloat() else 1.0f
                val outW = (viewW * outScale).toInt().coerceAtLeast(1)

                val chunkBitmaps = mutableListOf<Bitmap>()
                var chunkStartY = 0
                var currentChunkBitmap: Bitmap? = null
                var currentChunkCanvas: Canvas? = null
                var currentChunkH = 0
                var curY = 0

                fun ensureChunkFor(y: Int): Boolean {
                    if (currentChunkBitmap != null && y < chunkStartY + currentChunkH) return true
                    chunkStartY = y
                    currentChunkH = (targetTotalH - chunkStartY).coerceAtMost(chunkMaxH).coerceAtLeast(1)
                    val outH = (currentChunkH * outScale).toInt().coerceAtLeast(1)
                    val bmp = try {
                        Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
                    } catch (_: OutOfMemoryError) {
                        null
                    } ?: return false
                    val c = Canvas(bmp)
                    c.drawColor(Color.WHITE)
                    chunkBitmaps.add(bmp)
                    currentChunkBitmap = bmp
                    currentChunkCanvas = c
                    return true
                }

                fun finishAll() {
                    webView.scrollTo(savedScrollX, savedScrollY)
                    webView.evaluateJavascript(restoreChromeJs, null)
                    if (chunkBitmaps.isEmpty()) {
                        callback(emptyList(), emptyList())
                        return
                    }
                    pdfSaveExecutor.execute {
                        val outFiles = mutableListOf<File>()
                        val b64List = mutableListOf<String>()
                        try {
                            val dir = File(cacheDir, "gemini_share").apply { mkdirs() }
                            dir.listFiles()?.forEach { it.delete() }
                            chunkBitmaps.forEachIndexed { index, bmp ->
                                val outFile = File(dir, "webpage_${index + 1}.png")
                                val baos = ByteArrayOutputStream()
                                bmp.compress(Bitmap.CompressFormat.PNG, 100, baos)
                                bmp.recycle()
                                val bytes = baos.toByteArray()
                                FileOutputStream(outFile).use { it.write(bytes) }
                                outFiles.add(outFile)
                                b64List.add(Base64.encodeToString(bytes, Base64.NO_WRAP))
                            }
                            callback(outFiles, b64List)
                        } catch (_: Exception) {
                            chunkBitmaps.forEach {
                                try {
                                    if (!it.isRecycled) it.recycle()
                                } catch (_: Exception) {
                                }
                            }
                            callback(emptyList(), emptyList())
                        }
                    }
                }

                fun captureNextStep() {
                    if (isFinishing || isDestroyed || curY >= targetTotalH) {
                        finishAll()
                        return
                    }
                    if (!ensureChunkFor(curY)) {
                        finishAll()
                        return
                    }

                    val targetCssY = (curY / cssToPx).toInt()
                    webView.evaluateJavascript(
                        "(function(){window.scrollTo(0, $targetCssY); return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;})();",
                        null
                    )
                    webView.postDelayed({
                        if (isFinishing || isDestroyed) {
                            finishAll()
                            return@postDelayed
                        }
                        webView.evaluateJavascript(
                            "(function(){return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;})();"
                        ) { rawScrollY ->
                            if (isFinishing || isDestroyed) {
                                finishAll()
                                return@evaluateJavascript
                            }
                            val jsScrollY = rawScrollY?.trim()?.toFloatOrNull() ?: (webView.scrollY / cssToPx)
                            val actualY = (jsScrollY * cssToPx).toInt()
                            val srcTop = (curY - actualY).coerceIn(0, viewH - 1)
                            val remainingInChunk = (chunkStartY + currentChunkH) - curY
                            val drawH = (viewH - srcTop).coerceAtMost(remainingInChunk).coerceAtLeast(1)

                            val tile = try {
                                Bitmap.createBitmap(viewW, viewH, Bitmap.Config.ARGB_8888)
                            } catch (_: OutOfMemoryError) {
                                null
                            }
                            if (tile != null) {
                                val tc = Canvas(tile)
                                tc.translate(-webView.scrollX.toFloat(), -webView.scrollY.toFloat())
                                webView.draw(tc)

                                val localTop = curY - chunkStartY
                                val srcRect = Rect(0, srcTop, viewW, (srcTop + drawH).coerceAtMost(viewH))
                                val dstTop = (localTop * outScale).toInt()
                                val dstBottom = ((localTop + drawH) * outScale).toInt()
                                    .coerceAtMost(currentChunkBitmap?.height ?: Int.MAX_VALUE)
                                val dstRect = Rect(0, dstTop, outW, dstBottom)
                                currentChunkCanvas?.drawBitmap(tile, srcRect, dstRect, null)
                                tile.recycle()
                            }

                            curY += drawH
                            captureNextStep()
                        }
                    }, 85L)
                }

                captureNextStep()
            }
        }, 140L)
    }

    private fun launchAe3LocalPdfPicker() {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            type = "application/pdf"
        }
        try {
            ae3LocalPdfLauncher.launch(intent)
        } catch (_: Exception) {
            val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                type = "application/pdf"
            }
            try {
                ae3LocalPdfLauncher.launch(fallback)
            } catch (_: Exception) {
                Toast.makeText(this, "ファイル選択画面を開けませんでした", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun isAe3Host(host: String): Boolean {
        return host == "ae3.nagoya" || host.endsWith(".ae3.nagoya")
    }

    private fun syncSwipeRefreshEnabled() {
        if (!::swipeRefresh.isInitialized) return
        val ae3Open = ::ae3PdfSheetController.isInitialized && ae3PdfSheetController.isSheetOpen()
        val blocked = isWebOverlayOpen || ae3Open
        swipeRefresh.isEnabled = !blocked
        if (blocked && swipeRefresh.isRefreshing) {
            swipeRefresh.isRefreshing = false
        }
    }

    private fun updateBackToTactButtonVisibility(url: String?) {
        if (!::backToTactButton.isInitialized) return
        if (url.isNullOrBlank()) {
            backToTactButton.visibility = View.GONE
            if (::ae3PdfSheetController.isInitialized) {
                ae3PdfSheetController.setAe3Mode(false)
            }
            return
        }
        val host = Uri.parse(url).host?.lowercase() ?: ""
        if (host == TACT_HOST) {
            if (!url.contains("/__offline_library__")) {
                lastTactUrl = url
            }
            backToTactButton.visibility = View.GONE
            if (::ae3PdfSheetController.isInitialized) {
                ae3PdfSheetController.setAe3Mode(false)
            }
            return
        }
        // AE3 ページでは通常の「← TACTに戻る」ボタンの代わりに専用 PDF シート（内に TACT 復帰ボタンあり）を表示
        if (isAe3Host(host)) {
            backToTactButton.visibility = View.GONE
            if (::ae3PdfSheetController.isInitialized) {
                ae3PdfSheetController.setAe3Mode(true)
            }
            return
        }
        if (::ae3PdfSheetController.isInitialized) {
            ae3PdfSheetController.setAe3Mode(false)
        }
        // Campusmate 等、大学関連の遷移先ページでは右下に「← TACTに戻る」を表示
        val showReturn = host.endsWith("nagoya-u.ac.jp") ||
            host.endsWith("gifu-u.ac.jp") ||
            host.endsWith("thers.ac.jp")
        backToTactButton.visibility = if (showReturn) View.VISIBLE else View.GONE
    }

    private fun setupSwipeRefresh() {
        // ボトムシートやお知らせが開いている間、または WebView が最上部以外のときは引っ張り更新を無効化
        swipeRefresh.setOnChildScrollUpCallback { _, _ ->
            val ae3Open = ::ae3PdfSheetController.isInitialized && ae3PdfSheetController.isSheetOpen()
            isWebOverlayOpen || ae3Open || webView.scrollY > 0
        }
        swipeRefresh.setOnRefreshListener {
            webView.reload()
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (::ae3PdfSheetController.isInitialized && ae3PdfSheetController.isSheetOpen()) {
                    ae3PdfSheetController.closeSheet()
                } else if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        documentStartDarkScript?.remove()
        documentStartDarkScript = null
        fileUploadCallback?.onReceiveValue(null)
        fileUploadCallback = null
        if (::ae3PdfSheetController.isInitialized) {
            ae3PdfSheetController.destroy()
        }
        pdfSaveExecutor.shutdownNow()
        super.onDestroy()
    }

    /**
     * WebView 内の JS から呼び出されるネイティブ通知ブリッジ
     */
    inner class AndroidTactBridge {

        @JavascriptInterface
        fun syncTasks(tasksJson: String): Int {
            val count = ReminderScheduler.syncFromJson(applicationContext, tasksJson)
            lastScheduledCount = count
            return count
        }

        @JavascriptInterface
        fun syncTasksWithSettings(tasksJson: String, offsetsJson: String): Int {
            val count = ReminderScheduler.syncFromJson(applicationContext, tasksJson, offsetsJson)
            lastScheduledCount = count
            return count
        }

        @JavascriptInterface
        fun setNotifyNewAssignments(enabled: Boolean) {
            ReminderScheduler.saveNotifyNewAssignments(applicationContext, enabled)
        }

        @JavascriptInterface
        fun setBackgroundSyncIntervalHours(hours: Int) {
            ReminderScheduler.updatePeriodicBackgroundSync(applicationContext, hours)
        }

        @JavascriptInterface
        fun getBackgroundSyncIntervalHours(): Int {
            return ReminderScheduler.loadSyncIntervalHours(applicationContext)
        }

        @JavascriptInterface
        fun hasNotificationPermission(): Boolean {
            return isNotificationPermissionGranted()
        }

        @JavascriptInterface
        fun requestOrOpenNotificationSettings() {
            runOnUiThread {
                if (isNotificationPermissionGranted()) {
                    Toast.makeText(this@MainActivity, "通知はすでに許可されています", Toast.LENGTH_SHORT).show()
                    notifyWebPermissionChanged()
                    return@runOnUiThread
                }
                if (
                    Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                    ActivityCompat.shouldShowRequestPermissionRationale(
                        this@MainActivity,
                        Manifest.permission.POST_NOTIFICATIONS
                    )
                ) {
                    // まだシステムダイアログを再表示できる場合はダイアログを出す
                    notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    // システムにブロック済み、または Android 12 以下でオフの場合は通知設定画面へ直行
                    openAppNotificationSettings()
                }
            }
        }

        @JavascriptInterface
        fun getAppIcon(): String {
            val darkComp = ComponentName(applicationContext, "jp.thers.comfortabletact.LauncherDark")
            val state = packageManager.getComponentEnabledSetting(darkComp)
            return if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) "dark" else "light"
        }

        @JavascriptInterface
        fun setAppIcon(mode: String) {
            runOnUiThread {
                val useDark = mode == "dark"
                val lightComp = ComponentName(applicationContext, "jp.thers.comfortabletact.LauncherLight")
                val darkComp = ComponentName(applicationContext, "jp.thers.comfortabletact.LauncherDark")

                val enableComp = if (useDark) darkComp else lightComp
                val disableComp = if (useDark) lightComp else darkComp

                // 先に新しいアイコンを有効化してから古いアイコンを無効化（アイコン消失を防止）
                packageManager.setComponentEnabledSetting(
                    enableComp,
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
                    PackageManager.DONT_KILL_APP
                )
                packageManager.setComponentEnabledSetting(
                    disableComp,
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
                    PackageManager.DONT_KILL_APP
                )
                val label = if (useDark) "黒アイコン" else "白アイコン"
                Toast.makeText(
                    this@MainActivity,
                    "アプリアイコンを「$label」に変更しました（ホーム画面への反映に数秒かかることがあります）",
                    Toast.LENGTH_LONG
                ).show()
            }
        }

        @JavascriptInterface
        fun sendTestNotification() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    val granted = ContextCompat.checkSelfPermission(
                        this@MainActivity,
                        Manifest.permission.POST_NOTIFICATIONS
                    ) == PackageManager.PERMISSION_GRANTED
                    if (!granted) {
                        notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        return@runOnUiThread
                    }
                }
                ReminderScheduler.sendTestNotification(applicationContext, lastScheduledCount)
                Toast.makeText(this@MainActivity, "テスト通知を送信しました", Toast.LENGTH_SHORT).show()
            }
        }

        @JavascriptInterface
        fun getAppVersion(): String {
            return AppUpdater.getCurrentVersionName(applicationContext)
        }

        @JavascriptInterface
        fun checkForUpdate(silent: Boolean) {
            AppUpdater.checkForUpdateAsync(applicationContext) { info ->
                val escapedJson = org.json.JSONObject.quote(info.toJsonString())
                runOnUiThread {
                    webView.evaluateJavascript(
                        "window.__CTM_ON_UPDATE_RESULT__ && window.__CTM_ON_UPDATE_RESULT__($escapedJson, $silent);",
                        null
                    )
                }
            }
        }

        @JavascriptInterface
        fun downloadAndInstallUpdate(downloadUrl: String, version: String) {
            // セキュリティ保護: JS からの任意 URL 文字列は使用せず、ネイティブ側で検証済みの公式リリース URL のみ使用する
            AppUpdater.downloadAndInstallVerified(this@MainActivity)
        }

        @JavascriptInterface
        fun setDarkThemeActive(isDark: Boolean) {
            getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_DARK_ACTIVE, isDark)
                .apply()
            runOnUiThread {
                applyWebViewBackgroundForTheme()
            }
        }

        @JavascriptInterface
        fun setLiquidGlassEnabled(enabled: Boolean) {
            getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_LIQUID_GLASS, enabled)
                .apply()
            runOnUiThread {
                if (::ae3PdfSheetController.isInitialized) {
                    ae3PdfSheetController.applyTheme(isDarkThemeActive(), enabled)
                }
            }
        }

        @JavascriptInterface
        fun setOverlayOpen(open: Boolean) {
            isWebOverlayOpen = open
            runOnUiThread {
                syncSwipeRefreshEnabled()
            }
        }

        @JavascriptInterface
        fun reloadTactHome() {
            runOnUiThread {
                webView.loadUrl(TACT_HOME_URL)
            }
        }

        @JavascriptInterface
        fun getFavoritePdfs(): String {
            return FavoritePdfStore.listAsJson(applicationContext)
        }

        @JavascriptInterface
        fun openFavoritePdf(id: String) {
            val fav = FavoritePdfStore.findById(applicationContext, id) ?: return
            runOnUiThread {
                if (isTactPdfInSheetEnabled() && ::ae3PdfSheetController.isInitialized) {
                    // 課題一覧ボトムシートが開いていれば閉じてから PDF シートを表示
                    webView.evaluateJavascript(
                        "document.getElementById('ctm-close-btn') && document.getElementById('ctm-close-btn').click();",
                        null
                    )
                    ae3PdfSheetController.openFavoritePdfInSheet(fav)
                    return@runOnUiThread
                }
                val intent = Intent(this@MainActivity, PdfViewerActivity::class.java).apply {
                    putExtra(PdfViewerActivity.EXTRA_LOCAL_FILE_PATH, fav.localPath)
                    putExtra(PdfViewerActivity.EXTRA_PDF_URL, fav.sourceUrl)
                    putExtra(PdfViewerActivity.EXTRA_FILE_NAME, fav.fileName)
                    putExtra(PdfViewerActivity.EXTRA_FOLDER_NAME, fav.folderName)
                }
                startActivity(intent)
            }
        }

        @JavascriptInterface
        fun openGeminiSheet() {
            runOnUiThread {
                if (::ae3PdfSheetController.isInitialized) {
                    webView.evaluateJavascript(
                        "document.getElementById('ctm-close-btn') && document.getElementById('ctm-close-btn').click();",
                        null
                    )
                    ae3PdfSheetController.openGeminiInSheet(fromMenu = true)
                }
            }
        }

        @JavascriptInterface
        fun isTactPdfInSheetEnabled(): Boolean {
            return this@MainActivity.isTactPdfInSheetEnabled()
        }

        @JavascriptInterface
        fun setTactPdfInSheetEnabled(enabled: Boolean) {
            getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_TACT_PDF_IN_SHEET, enabled)
                .apply()
        }

        @JavascriptInterface
        fun getSheetMaxHeightPercent(): Int {
            return getSavedSheetMaxHeightPercent()
        }

        @JavascriptInterface
        fun setSheetMaxHeightPercent(percent: Int) {
            val normalized = if (percent in 80..99) percent else 0
            getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
                .edit()
                .putInt(KEY_SHEET_MAX_HEIGHT_PCT, normalized)
                .apply()
            runOnUiThread {
                if (::ae3PdfSheetController.isInitialized) {
                    ae3PdfSheetController.setMaxHeightPercent(normalized)
                }
            }
        }

        @JavascriptInterface
        fun updateFavoritePdfFolder(id: String, newFolderName: String): Boolean {
            return FavoritePdfStore.updateFolder(applicationContext, id, newFolderName)
        }

        @JavascriptInterface
        fun reorderFavoritePdfs(orderedIdsJson: String): Boolean {
            return FavoritePdfStore.reorderByIds(applicationContext, orderedIdsJson)
        }

        @JavascriptInterface
        fun syncSiteNames(sitesJson: String) {
            try {
                val obj = org.json.JSONObject(sitesJson)
                val keys = obj.keys()
                while (keys.hasNext()) {
                    val key = keys.next()
                    val title = obj.optString(key, "").trim()
                    if (key.isNotEmpty() && title.isNotEmpty()) {
                        siteNameMap[key] = title
                    }
                }
            } catch (_: Exception) {
            }
        }

        @JavascriptInterface
        fun removeFavoritePdf(id: String): Boolean {
            return FavoritePdfStore.removeById(applicationContext, id)
        }

        @JavascriptInterface
        fun removeFavoritePdfByUrl(url: String): Boolean {
            val removed = FavoritePdfStore.removeByUrl(applicationContext, url)
            if (removed) {
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "お気に入りから削除しました", Toast.LENGTH_SHORT).show()
                }
            }
            return removed
        }

        @JavascriptInterface
        fun pickAndImportLocalPdfs(folderName: String) {
            runOnUiThread {
                val normalized = folderName.trim().ifEmpty { FavoritePdfStore.DEFAULT_FOLDER }
                pendingLocalPdfFolder = normalized
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    type = "application/pdf"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                try {
                    localPdfImportLauncher.launch(intent)
                } catch (_: Exception) {
                    val fallback = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        type = "application/pdf"
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    try {
                        localPdfImportLauncher.launch(fallback)
                    } catch (_: Exception) {
                        Toast.makeText(this@MainActivity, "ファイル選択画面を開けませんでした", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }

        @JavascriptInterface
        fun isDataSaverCacheEnabled(): Boolean {
            return StaticAssetCache.isEnabled(applicationContext)
        }

        @JavascriptInterface
        fun setDataSaverCacheEnabled(enabled: Boolean) {
            StaticAssetCache.setEnabled(applicationContext, enabled)
        }

        @JavascriptInterface
        fun getDataSaverCacheSizeBytes(): Long {
            return StaticAssetCache.getCacheSizeBytes(applicationContext) +
                PdfAutoCache.getCacheSizeBytes(applicationContext)
        }

        @JavascriptInterface
        fun clearDataSaverCache(): Boolean {
            StaticAssetCache.clearCache(applicationContext)
            PdfAutoCache.clearCache(applicationContext)
            runOnUiThread {
                Toast.makeText(
                    this@MainActivity,
                    "一時キャッシュを削除しました（お気に入り保存資料はそのまま残ります）",
                    Toast.LENGTH_SHORT
                ).show()
            }
            return true
        }

        @JavascriptInterface
        fun isCellularNetwork(): Boolean {
            return isUsingCellularNetwork()
        }

        @JavascriptInterface
        fun savePdfFromUrl(url: String, fileName: String) {
            runOnUiThread {
                val folderName = guessCourseFolderName(url)
                val ua = webView.settings.userAgentString ?: ""
                if (isUsingCellularNetwork()) {
                    AlertDialog.Builder(this@MainActivity)
                        .setTitle("モバイル通信でオフライン保存しますか？")
                        .setMessage("現在 Wi-Fi に接続されていません。モバイルデータ通信を使って「$fileName」をオフライン保存しますか？")
                        .setPositiveButton("続行して保存") { _, _ ->
                            executeDirectPdfSave(url, fileName, folderName, ua)
                        }
                        .setNegativeButton("キャンセル") { _, _ ->
                            notifyPdfSaveResult(url, false, "")
                        }
                        .setOnCancelListener {
                            notifyPdfSaveResult(url, false, "")
                        }
                        .show()
                } else {
                    executeDirectPdfSave(url, fileName, folderName, ua)
                }
            }
        }
    }

    private fun isDarkThemeActive(): Boolean {
        return getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
            .getBoolean(KEY_DARK_ACTIVE, false)
    }

    private fun isLiquidGlassActive(): Boolean {
        return getSharedPreferences(PREFS_UI, Context.MODE_PRIVATE)
            .getBoolean(KEY_LIQUID_GLASS, false)
    }

    private fun applyWebViewBackgroundForTheme() {
        val isDark = isDarkThemeActive()
        applyWebViewBackgroundForUrl(if (::webView.isInitialized) webView.url else null)
        syncDocumentStartDarkScript(isDark)
        if (::ae3PdfSheetController.isInitialized) {
            ae3PdfSheetController.applyTheme(isDark, isLiquidGlassActive())
        }
    }

    private fun applyWebViewBackgroundForUrl(url: String?) {
        val isTactOrInitial = url.isNullOrBlank() ||
            Uri.parse(url).host?.equals(TACT_HOST, ignoreCase = true) == true
        val useDarkBg = isDarkThemeActive() && isTactOrInitial
        val bg = if (useDarkBg) Color.parseColor("#12151C") else Color.WHITE
        window.decorView.setBackgroundColor(bg)
        webView.setBackgroundColor(bg)
        swipeRefresh.setBackgroundColor(bg)
    }

    private fun isUsingCellularNetwork(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        val isWifiOrEthernet = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        val isCellular = caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
        return isCellular && !isWifiOrEthernet
    }

    private fun executeDirectPdfSave(url: String, fileName: String, folderName: String, ua: String) {
        pdfSaveExecutor.execute {
            val result = FavoritePdfStore.downloadAndSaveFromUrl(
                context = applicationContext,
                sourceUrl = url,
                fileName = fileName,
                folderName = folderName,
                userAgent = ua
            )
            runOnUiThread {
                Toast.makeText(
                    this@MainActivity,
                    result.message,
                    if (result.success) Toast.LENGTH_SHORT else Toast.LENGTH_LONG
                ).show()
                notifyPdfSaveResult(url, result.success, result.message)
            }
        }
    }

    private fun notifyPdfSaveResult(url: String, success: Boolean, message: String) {
        val qUrl = org.json.JSONObject.quote(url)
        val qMsg = org.json.JSONObject.quote(message)
        webView.evaluateJavascript(
            "window.__CTM_ON_PDF_SAVE_RESULT__ && window.__CTM_ON_PDF_SAVE_RESULT__($qUrl, $success, $qMsg);",
            null
        )
    }

    /**
     * ファイル選択画面起動用の Intent を安全に組み立てる
     */
    private fun buildFileChooserIntent(params: WebChromeClient.FileChooserParams?): Intent {
        val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }

        val resolvedMimes = (params?.acceptTypes ?: emptyArray())
            .flatMap { it.split(",") }
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .mapNotNull { token ->
                when {
                    token == "*/*" -> "*/*"
                    token.startsWith(".") -> {
                        val ext = token.removePrefix(".").lowercase()
                        MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                    }
                    token.contains("/") -> token
                    else -> null
                }
            }
            .distinct()

        when {
            resolvedMimes.isEmpty() || resolvedMimes.contains("*/*") -> {
                intent.type = "*/*"
            }
            resolvedMimes.size == 1 -> {
                intent.type = resolvedMimes.first()
            }
            else -> {
                intent.type = "*/*"
                intent.putExtra(Intent.EXTRA_MIME_TYPES, resolvedMimes.toTypedArray())
            }
        }
        return intent
    }

    /**
     * 単一選択・複数選択（clipData）の両方から選択された URI 一覧を取り出す
     */
    private fun extractSelectedUris(resultCode: Int, data: Intent?): List<Uri> {
        if (resultCode != Activity.RESULT_OK || data == null) return emptyList()
        val list = mutableListOf<Uri>()
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i)?.uri?.let { list.add(it) }
            }
        }
        if (list.isEmpty()) {
            data.data?.let { list.add(it) }
        }
        if (list.isEmpty()) {
            WebChromeClient.FileChooserParams.parseResult(resultCode, data)?.let { parsed ->
                list.addAll(parsed)
            }
        }
        return list
    }

    /**
     * 外部ファイルアプリの URI をアプリ内キャッシュへ一時コピーし、元のファイル名を維持した FileProvider URI を返す
     */
    private fun stageUploadFilesToCache(uris: List<Uri>): List<Uri> {
        val baseDir = File(cacheDir, "upload_temp")
        if (!baseDir.exists()) {
            baseDir.mkdirs()
        }
        // 1時間以上前の一時ディレクトリを掃除
        val expireBefore = System.currentTimeMillis() - 60L * 60L * 1000L
        baseDir.listFiles()?.forEach { child ->
            if (child.lastModified() < expireBefore) {
                child.deleteRecursively()
            }
        }

        val batchDir = File(baseDir, System.currentTimeMillis().toString())
        batchDir.mkdirs()

        val result = mutableListOf<Uri>()
        uris.forEachIndexed { index, uri ->
            try {
                val originalName = queryDisplayName(uri)
                    ?.replace(Regex("[\\\\/:*?\"<>|]"), "_")
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: "upload_${index + 1}"

                val subDir = if (uris.size > 1) File(batchDir, index.toString()).apply { mkdirs() } else batchDir
                val outFile = File(subDir, originalName)

                contentResolver.openInputStream(uri)?.use { input ->
                    FileOutputStream(outFile).use { output ->
                        input.copyTo(output, bufferSize = 16 * 1024)
                    }
                } ?: throw IllegalStateException("ストリームを開けませんでした")

                if (outFile.exists() && outFile.length() > 0L) {
                    val providerUri = FileProvider.getUriForFile(
                        applicationContext,
                        "${packageName}.fileprovider",
                        outFile
                    )
                    result.add(providerUri)
                } else {
                    result.add(uri)
                }
            } catch (_: Exception) {
                // コピーに失敗した場合は元の URI にフォールバック
                result.add(uri)
            }
        }
        return result
    }

    private fun queryDisplayName(uri: Uri): String? {
        return try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0) cursor.getString(idx) else null
                } else {
                    null
                }
            }
        } catch (_: Exception) {
            null
        } ?: uri.lastPathSegment?.substringAfterLast('/')
    }
}
