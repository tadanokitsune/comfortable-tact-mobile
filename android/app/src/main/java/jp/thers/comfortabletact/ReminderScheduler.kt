package jp.thers.comfortabletact

import android.content.Context
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import org.json.JSONArray
import java.util.concurrent.TimeUnit

/**
 * WebView から受け取った未完了課題・小テストと通知タイミング設定をもとに、
 * ローカル通知を一括予約・更新し、バックグラウンド定期同期を管理するスケジューラ
 */
object ReminderScheduler {

    private const val WORK_TAG = "ctm_deadline_reminder"
    private const val PERIODIC_SYNC_WORK_NAME = "ctm_periodic_background_sync"
    private const val PREFS_NAME = "ctm_reminder_settings_prefs"
    private const val KEY_OFFSETS_JSON = "offsets_json"
    private const val KEY_NOTIFY_NEW_ASSIGNMENTS = "notify_new_assignments"
    private const val KEY_SYNC_INTERVAL_HOURS = "sync_interval_hours"
    private const val KEY_MANUAL_TASKS_JSON = "manual_tasks_json"
    const val DEFAULT_SYNC_INTERVAL_HOURS = 6

    // デフォルト: 24時間前 / 3時間前 / 1時間前 (分単位)
    private val DEFAULT_OFFSETS_MINUTES = listOf(1440, 180, 60)

    /**
     * 保存済みの同期間隔（初期値 6時間）でバックグラウンド定期同期を登録します。
     */
    fun ensurePeriodicBackgroundSync(context: Context) {
        val hours = loadSyncIntervalHours(context)
        applyPeriodicBackgroundSync(context, hours, replace = false)
    }

    /**
     * バックグラウンド同期間隔（時間単位、0以下ならオフ）を保存して即座に反映します。
     */
    fun updatePeriodicBackgroundSync(context: Context, intervalHours: Int) {
        val normalized = if (intervalHours <= 0) 0 else intervalHours.coerceIn(1, 24)
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putInt(KEY_SYNC_INTERVAL_HOURS, normalized)
            .apply()
        applyPeriodicBackgroundSync(context, normalized, replace = true)
    }

    fun loadSyncIntervalHours(context: Context): Int {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getInt(KEY_SYNC_INTERVAL_HOURS, DEFAULT_SYNC_INTERVAL_HOURS)
    }

    private fun applyPeriodicBackgroundSync(context: Context, intervalHours: Int, replace: Boolean) {
        val workManager = WorkManager.getInstance(context)
        if (intervalHours <= 0) {
            workManager.cancelUniqueWork(PERIODIC_SYNC_WORK_NAME)
            return
        }

        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()

        val periodicRequest = PeriodicWorkRequestBuilder<BackgroundSyncWorker>(
            intervalHours.toLong(), TimeUnit.HOURS
        )
            .setConstraints(constraints)
            .build()

        val policy = if (replace) {
            ExistingPeriodicWorkPolicy.UPDATE
        } else {
            ExistingPeriodicWorkPolicy.KEEP
        }

        workManager.enqueueUniquePeriodicWork(
            PERIODIC_SYNC_WORK_NAME,
            policy,
            periodicRequest
        )
    }

    fun saveOffsetsJson(context: Context, offsetsJson: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_OFFSETS_JSON, offsetsJson)
            .apply()
    }

    fun loadSavedOffsetsJson(context: Context): String? {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_OFFSETS_JSON, null)
    }

    fun saveNotifyNewAssignments(context: Context, enabled: Boolean) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putBoolean(KEY_NOTIFY_NEW_ASSIGNMENTS, enabled)
            .apply()
    }

    fun loadNotifyNewAssignments(context: Context): Boolean {
        return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_NOTIFY_NEW_ASSIGNMENTS, true)
    }

    private fun formatOffsetLabel(minutes: Int): String {
        return when {
            minutes >= 1440 && minutes % 1440 == 0 -> "あと${minutes / 1440}日"
            minutes >= 60 && minutes % 60 == 0 -> "あと${minutes / 60}時間"
            else -> "あと${minutes}分"
        }
    }

    private fun parseOffsetsMinutes(offsetsJson: String?): List<Int> {
        if (offsetsJson.isNullOrBlank()) return DEFAULT_OFFSETS_MINUTES
        return try {
            val array = JSONArray(offsetsJson)
            val list = mutableListOf<Int>()
            for (i in 0 until array.length()) {
                val mins = array.optInt(i, -1)
                if (mins > 0) list.add(mins)
            }
            list.distinct().sortedDescending()
        } catch (_: Exception) {
            DEFAULT_OFFSETS_MINUTES
        }
    }

    /**
     * 未完了タスクの JSON 配列と通知タイミング（分単位の JSON 配列）を受け取り、
     * 既存予約をすべて置き換えます。offsetsJson が "[]" の場合は通知を全キャンセルします。
     * preserveManualTasks=true のとき（バックグラウンド定期同期時）は、保存済みの手動課題を自動マージします。
     * @return 予約された通知の総件数
     */
    fun syncFromJson(
        context: Context,
        tasksJson: String,
        offsetsJson: String? = null,
        preserveManualTasks: Boolean = false
    ): Int {
        val nowMs = System.currentTimeMillis()
        val effectiveTasksJson = mergeOrSaveManualTasks(context, tasksJson, preserveManualTasks, nowMs)

        // ホーム画面ウィジェットも同時に最新化
        DeadlineWidgetProvider.saveTasksAndRefresh(context, effectiveTasksJson)

        ReminderWorker.ensureNotificationChannel(context)
        if (offsetsJson != null) {
            saveOffsetsJson(context, offsetsJson)
        }
        val effectiveOffsetsJson = offsetsJson ?: loadSavedOffsetsJson(context)

        val workManager = WorkManager.getInstance(context)

        // 提出済み・完了チェック済み・設定変更前の通知を残さないため一旦クリア
        workManager.cancelAllWorkByTag(WORK_TAG)

        val offsetsMinutes = parseOffsetsMinutes(effectiveOffsetsJson)
        if (offsetsMinutes.isEmpty()) {
            return 0
        }

        var scheduledCount = 0

        try {
            val array = JSONArray(effectiveTasksJson)
            for (i in 0 until array.length()) {
                val obj = array.optJSONObject(i) ?: continue
                val id = obj.optString("id", "")
                val title = obj.optString("title", "無題のタスク")
                val courseTitle = obj.optString("courseTitle", "")
                val type = obj.optString("type", "assignment")
                val dueMs = obj.optLong("dueMs", 0L)
                val url = obj.optString("url", "")

                if (dueMs <= nowMs) continue

                val typeLabel = if (type == "quiz") "小テスト" else "課題"

                for (mins in offsetsMinutes) {
                    val leadTimeMs = mins.toLong() * 60L * 1000L
                    val triggerAtMs = dueMs - leadTimeMs
                    val delayMs = triggerAtMs - nowMs
                    if (delayMs <= 0L) continue

                    val label = formatOffsetLabel(mins)
                    val notifId = "${id}_${mins}m".hashCode()
                    val notifTitle = "【${label}】${typeLabel}の締切が近づいています"
                    val notifBody = if (courseTitle.isNotBlank()) {
                        "$courseTitle：$title"
                    } else {
                        title
                    }

                    val data = Data.Builder()
                        .putString(ReminderWorker.KEY_TITLE, notifTitle)
                        .putString(ReminderWorker.KEY_BODY, notifBody)
                        .putString(ReminderWorker.KEY_URL, url)
                        .putInt(ReminderWorker.KEY_NOTIF_ID, notifId)
                        .putString(ReminderWorker.KEY_TASK_ID, id)
                        .putString(ReminderWorker.KEY_TASK_TYPE, type)
                        .build()

                    val request = OneTimeWorkRequestBuilder<ReminderWorker>()
                        .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
                        .addTag(WORK_TAG)
                        .setInputData(data)
                        .build()

                    workManager.enqueue(request)
                    scheduledCount++
                }
            }
        } catch (_: Exception) {
            // JSON パース失敗時はクラッシュさせず 0 件扱い
        }

        return scheduledCount
    }

    private fun mergeOrSaveManualTasks(
        context: Context,
        tasksJson: String,
        preserveManualTasks: Boolean,
        nowMs: Long
    ): String {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        return try {
            val incoming = JSONArray(tasksJson)
            if (!preserveManualTasks) {
                // WebView からの最新同期：手動課題（id が manual_ 始まり）を抽出して保存
                val manualArr = JSONArray()
                for (i in 0 until incoming.length()) {
                    val obj = incoming.optJSONObject(i) ?: continue
                    val id = obj.optString("id", "")
                    if (id.startsWith("manual_") && obj.optLong("dueMs", 0L) > nowMs) {
                        manualArr.put(obj)
                    }
                }
                prefs.edit().putString(KEY_MANUAL_TASKS_JSON, manualArr.toString()).apply()
                tasksJson
            } else {
                // バックグラウンド同期：保存済みの未期限切れ手動課題をマージして保持
                val savedRaw = prefs.getString(KEY_MANUAL_TASKS_JSON, "[]") ?: "[]"
                val savedManual = JSONArray(savedRaw)
                if (savedManual.length() == 0) return tasksJson

                val seenIds = mutableSetOf<String>()
                for (i in 0 until incoming.length()) {
                    val id = incoming.optJSONObject(i)?.optString("id", "") ?: ""
                    if (id.isNotEmpty()) seenIds.add(id)
                }
                for (i in 0 until savedManual.length()) {
                    val obj = savedManual.optJSONObject(i) ?: continue
                    val id = obj.optString("id", "")
                    if (id.isNotEmpty() && !seenIds.contains(id) && obj.optLong("dueMs", 0L) > nowMs) {
                        incoming.put(obj)
                        seenIds.add(id)
                    }
                }
                incoming.toString()
            }
        } catch (_: Exception) {
            tasksJson
        }
    }

    /**
     * 動作確認用のテスト通知を即時送信します。
     */
    fun sendTestNotification(context: Context, scheduledCount: Int) {
        val body = if (scheduledCount > 0) {
            "通知は正常に動作しています！現在 ${scheduledCount} 件の締切リマインドが予約されています（6時間おきに自動同期）。"
        } else {
            "通知は正常に動作しています！（現在、締切前の未完了リマインド予約はありません）"
        }
        ReminderWorker.showNotification(
            context = context,
            notificationId = 999901,
            title = "Comfortable TACT 通知テスト",
            body = body,
            targetUrl = "https://tact.ac.thers.ac.jp/portal"
        )
    }
}
