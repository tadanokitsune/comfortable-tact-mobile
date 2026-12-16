package jp.thers.comfortabletact

import android.content.Context
import android.webkit.CookieManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * アプリを閉じている間も 6 時間おきに TACT の最新課題を取得し、
 * 締切リマインド通知の予約更新と新着課題の通知を行うバックグラウンドワーカー
 */
class BackgroundSyncWorker(
    context: Context,
    params: WorkerParameters
) : Worker(context, params) {

    companion object {
        private const val TACT_ORIGIN = "https://tact.ac.thers.ac.jp"
        private const val PREFS_NAME = "ctm_bg_sync_prefs"
        private const val KEY_KNOWN_IDS = "known_assignment_ids"
    }

    override fun doWork(): Result {
        // 締切通知・新着通知の両方がオフなら同期不要
        val offsetsJson = ReminderScheduler.loadSavedOffsetsJson(applicationContext)
        val notifyNewEnabled = ReminderScheduler.loadNotifyNewAssignments(applicationContext)
        if (offsetsJson == "[]" && !notifyNewEnabled) {
            return Result.success()
        }

        val cookie = try {
            CookieManager.getInstance().getCookie(TACT_ORIGIN)
        } catch (_: Exception) {
            null
        }
        if (cookie.isNullOrBlank()) {
            return Result.success()
        }

        return try {
            // 1. セッション有効性チェック（未ログイン / セッション切れなら静かに終了）
            val sessionJson = httpGetJson("$TACT_ORIGIN/direct/session/current.json", cookie)
                ?: return Result.success()
            val userId = sessionJson.optString("userId", "").trim()
            if (userId.isEmpty()) {
                return Result.success()
            }

            // 2. サイト名マップを取得
            val siteNames = mutableMapOf<String, String>()
            val sitesJson = httpGetJson("$TACT_ORIGIN/direct/site.json?_limit=200", cookie)
            val siteCollection = sitesJson?.optJSONArray("site_collection")
            if (siteCollection != null) {
                for (i in 0 until siteCollection.length()) {
                    val s = siteCollection.optJSONObject(i) ?: continue
                    val id = s.optString("id", "")
                    val title = s.optString("title", "")
                    if (id.isNotEmpty() && title.isNotEmpty()) {
                        siteNames[id] = title
                    }
                }
            }

            // 3. 課題一覧を取得して未提出・締切前の課題を抽出
            val asgnJson = httpGetJson("$TACT_ORIGIN/direct/assignment/my.json", cookie)
                ?: return Result.success()
            val collection = asgnJson.optJSONArray("assignment_collection")
                ?: return Result.success()

            val nowMs = System.currentTimeMillis()
            val pendingArray = JSONArray()
            val currentIds = mutableSetOf<String>()
            val newlyFound = mutableListOf<Pair<String, String>>() // (courseTitle, taskTitle)

            val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val hasInitialized = prefs.contains(KEY_KNOWN_IDS)
            val knownIds = prefs.getStringSet(KEY_KNOWN_IDS, emptySet()) ?: emptySet()

            for (i in 0 until collection.length()) {
                val item = collection.optJSONObject(i) ?: continue
                if (item.optBoolean("draft", false)) continue

                val dueMs = parseDueTimeMs(item) ?: continue
                if (dueMs <= nowMs) continue

                if (isSubmitted(item)) continue

                val siteId = item.optString("context", "")
                val rawId = item.optString("id", item.optString("entityId", ""))
                val title = item.optString("title", "無題の課題")
                val taskId = "asgn_${if (rawId.isNotEmpty()) rawId else "${siteId}_$title"}"
                val courseTitle = siteNames[siteId] ?: siteId
                val siteUrl = "$TACT_ORIGIN/portal/site/$siteId"

                currentIds.add(taskId)
                if (hasInitialized && !knownIds.contains(taskId)) {
                    newlyFound.add(courseTitle to title)
                }

                val taskObj = JSONObject().apply {
                    put("id", taskId)
                    put("title", title)
                    put("courseTitle", courseTitle)
                    put("type", "assignment")
                    put("dueMs", dueMs)
                    put("url", siteUrl)
                }
                pendingArray.put(taskObj)
            }

            // 既知の課題 ID セットを保存（初回は新着通知を鳴らさない）
            prefs.edit().putStringSet(KEY_KNOWN_IDS, currentIds).apply()

            // 4. 締切リマインド通知の予約を更新（端末に手動追加した課題も保持してマージ）
            ReminderScheduler.syncFromJson(
                context = applicationContext,
                tasksJson = pendingArray.toString(),
                offsetsJson = offsetsJson,
                preserveManualTasks = true
            )

            // 5. 新着課題通知がオンのときだけ通知
            if (notifyNewEnabled && newlyFound.isNotEmpty()) {
                val body = if (newlyFound.size == 1) {
                    val (course, title) = newlyFound.first()
                    "$course：$title"
                } else {
                    val (course, title) = newlyFound.first()
                    "$course：$title ほか ${newlyFound.size - 1} 件"
                }
                ReminderWorker.showNotification(
                    context = applicationContext,
                    notificationId = 999902,
                    title = "TACT に新着課題が追加されました",
                    body = body,
                    targetUrl = "$TACT_ORIGIN/portal"
                )
            }

            Result.success()
        } catch (_: Exception) {
            // ネットワーク一時エラー等は次回定期実行に任せる
            Result.retry()
        }
    }

    private fun httpGetJson(urlString: String, cookie: String): JSONObject? {
        val conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 15_000
            readTimeout = 15_000
            instanceFollowRedirects = false
            setRequestProperty("Cookie", cookie)
            setRequestProperty("Accept", "application/json")
        }
        return try {
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                null
            } else {
                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                JSONObject(text)
            }
        } finally {
            conn.disconnect()
        }
    }

    private fun parseDueTimeMs(item: JSONObject): Long? {
        val dueObj = item.optJSONObject("dueTime") ?: item.optJSONObject("closeTime")
        if (dueObj != null) {
            val timeMs = dueObj.optLong("time", -1L)
            if (timeMs > 0L) return timeMs
            val epochSec = dueObj.optLong("epochSecond", -1L)
            if (epochSec > 0L) return epochSec * 1000L
        }
        return null
    }

    private fun isSubmitted(item: JSONObject): Boolean {
        val subs = item.optJSONArray("submissions") ?: return false
        for (i in 0 until subs.length()) {
            val sub = subs.optJSONObject(i) ?: continue
            if (sub.optBoolean("draft", false)) continue
            val statusText = sub.optString("status", "")
            if (
                statusText.contains("開始されていません") ||
                statusText.contains("Not Started") ||
                statusText.contains("進行中") ||
                statusText.contains("In Progress")
            ) {
                continue
            }
            val epochSec = sub.optLong("dateSubmittedEpochSeconds", 0L)
            val dateStr = sub.optString("dateSubmitted", "").trim()
            if (sub.optBoolean("userSubmission", false) && (epochSec > 0L || dateStr.isNotEmpty())) {
                return true
            }
        }
        return false
    }
}
