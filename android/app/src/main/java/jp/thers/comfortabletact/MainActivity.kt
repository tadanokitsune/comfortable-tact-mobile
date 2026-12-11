package jp.thers.comfortabletact

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.Settings
import android.view.View
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout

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

        // SSO 認証・大学関連ドメインは WebView 内でそのまま遷移させる
        private val INTERNAL_HOST_SUFFIXES = listOf(
            "thers.ac.jp",
            "nagoya-u.ac.jp",
            "gifu-u.ac.jp",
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

    private var injectedScriptCache: String? = null
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var lastScheduledCount: Int = 0
    private var isWebOverlayOpen: Boolean = false
    private val siteNameMap = mutableMapOf<String, String>()
    private val pdfSaveExecutor = java.util.concurrent.Executors.newFixedThreadPool(2)

    // 課題ファイル提出用のファイル選択ランチャー
    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        fileUploadCallback?.onReceiveValue(uris)
        fileUploadCallback = null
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

        ReminderWorker.ensureNotificationChannel(this)
        ReminderScheduler.ensurePeriodicBackgroundSync(this)
        requestNotificationPermissionIfNeeded()

        setupWebView()
        setupSwipeRefresh()
        setupBackNavigation()

        val targetUrl = intent?.getStringExtra(EXTRA_TARGET_URL)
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
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE

        // JS からネイティブ通知スケジューラを呼び出すブリッジを登録
        webView.addJavascriptInterface(AndroidTactBridge(), "AndroidTactBridge")
        applyWebViewBackgroundForTheme()

        // SSO 認証セッションを維持するため Cookie を有効化
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.webViewClient = object : WebViewClient() {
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
                // ダークモード時は最初の描画フレームで即座にダーク背景を当てて白フラッシュを防止
                if (isDarkThemeActive() && url != null && Uri.parse(url).host?.equals(TACT_HOST, ignoreCase = true) == true) {
                    view?.evaluateJavascript(
                        "(function(){var d=document.documentElement;d.classList.add('ctm-page-dark');if(!document.getElementById('ctm-early-dark')){var s=document.createElement('style');s.id='ctm-early-dark';s.textContent='html,body,#pageBody,.Mrphs-portalWrapper,.Mrphs-mainContent{background:#12151c!important;color:#e5e7eb!important;}';(document.head||d).appendChild(s);}})();",
                        null
                    )
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                swipeRefresh.isRefreshing = false
                CookieManager.getInstance().flush()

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
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: return false
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    fileUploadCallback = null
                    false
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
        val intent = Intent(this, PdfViewerActivity::class.java).apply {
            putExtra(PdfViewerActivity.EXTRA_PDF_URL, url)
            putExtra(PdfViewerActivity.EXTRA_FILE_NAME, fileName)
            putExtra(PdfViewerActivity.EXTRA_USER_AGENT, userAgent)
            putExtra(PdfViewerActivity.EXTRA_FOLDER_NAME, folderName)
        }
        startActivity(intent)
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

    private fun injectComfortableTactScript() {
        val script = injectedScriptCache ?: try {
            assets.open("comfortable-tact.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
                .also { injectedScriptCache = it }
        } catch (_: Exception) {
            return
        }
        webView.evaluateJavascript(script, null)
    }

    private fun setupSwipeRefresh() {
        // ボトムシートやお知らせが開いている間、または WebView が最上部以外のときは引っ張り更新を無効化
        swipeRefresh.setOnChildScrollUpCallback { _, _ ->
            isWebOverlayOpen || webView.scrollY > 0
        }
        swipeRefresh.setOnRefreshListener {
            webView.reload()
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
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
            AppUpdater.downloadAndInstall(this@MainActivity, downloadUrl, version)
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
        fun setOverlayOpen(open: Boolean) {
            isWebOverlayOpen = open
            runOnUiThread {
                swipeRefresh.isEnabled = !open
                if (open && swipeRefresh.isRefreshing) {
                    swipeRefresh.isRefreshing = false
                }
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

    private fun applyWebViewBackgroundForTheme() {
        val bg = if (isDarkThemeActive()) Color.parseColor("#12151C") else Color.WHITE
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
}
