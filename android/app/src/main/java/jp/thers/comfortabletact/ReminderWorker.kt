package jp.thers.comfortabletact

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * 課題・小テストの締切リマインド通知を表示する WorkManager ワーカー
 */
class ReminderWorker(
    context: Context,
    params: WorkerParameters
) : Worker(context, params) {

    companion object {
        const val CHANNEL_ID = "ctm_deadline_channel"
        const val CHANNEL_NAME = "課題・小テスト締切リマインド"
        const val KEY_TITLE = "title"
        const val KEY_BODY = "body"
        const val KEY_URL = "url"
        const val KEY_NOTIF_ID = "notif_id"
        const val KEY_TASK_ID = "task_id"
        const val KEY_TASK_TYPE = "task_type"
        private const val TACT_ORIGIN = "https://tact.ac.thers.ac.jp"

        fun ensureNotificationChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "TACT の未完了課題・小テストの締切前リマインド通知"
                }
                val manager = context.getSystemService(NotificationManager::class.java)
                manager?.createNotificationChannel(channel)
            }
        }

        fun showNotification(
            context: Context,
            notificationId: Int,
            title: String,
            body: String,
            targetUrl: String?
        ) {
            ensureNotificationChannel(context)

            // Android 13+ で通知権限がない場合は安全にスキップ
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) return
            }

            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if (!targetUrl.isNullOrBlank()) {
                    putExtra(MainActivity.EXTRA_TARGET_URL, targetUrl)
                }
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                notificationId,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_popup_reminder)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .build()

            NotificationManagerCompat.from(context).notify(notificationId, notification)
        }
    }

    override fun doWork(): Result {
        val title = inputData.getString(KEY_TITLE) ?: "TACT 締切リマインド"
        val body = inputData.getString(KEY_BODY) ?: "まもなく締切の課題があります"
        val url = inputData.getString(KEY_URL)
        val notifId = inputData.getInt(KEY_NOTIF_ID, (System.currentTimeMillis() % Int.MAX_VALUE).toInt())
        val taskId = inputData.getString(KEY_TASK_ID) ?: ""
        val taskType = inputData.getString(KEY_TASK_TYPE) ?: ""

        // 通知を出す直前に別端末での提出状況を確認（手動課題・オフライン・エラー時はそのまま通知）
        if (taskType == "assignment" && taskId.isNotEmpty() && !taskId.startsWith("manual_") && isAlreadySubmittedOnServer(taskId)) {
            return Result.success()
        }

        showNotification(applicationContext, notifId, title, body, url)
        return Result.success()
    }

    /**
     * 通知直前に TACT API を確認し、該当課題がすでに提出済みなら true を返します。
     * オフライン・セッション切れ・通信エラー時は安全側（false）を返して予定通り通知します。
     */
    private fun isAlreadySubmittedOnServer(taskId: String): Boolean {
        return try {
            val cookie = CookieManager.getInstance().getCookie(TACT_ORIGIN)
            if (cookie.isNullOrBlank()) return false

            val conn = (URL("$TACT_ORIGIN/direct/assignment/my.json").openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 8_000
                readTimeout = 8_000
                instanceFollowRedirects = false
                setRequestProperty("Cookie", cookie)
                setRequestProperty("Accept", "application/json")
            }
            val json = try {
                if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                    return false
                }
                val text = conn.inputStream.bufferedReader(Charsets.UTF_8).use { it.readText() }
                JSONObject(text)
            } finally {
                conn.disconnect()
            }

            val list = json.optJSONArray("assignment_collection") ?: return false
            for (i in 0 until list.length()) {
                val item = list.optJSONObject(i) ?: continue
                val siteId = item.optString("context", "")
                val rawId = item.optString("id", item.optString("entityId", ""))
                val itemTitle = item.optString("title", "無題の課題")
                val candidateId = "asgn_${if (rawId.isNotEmpty()) rawId else "${siteId}_$itemTitle"}"
                if (candidateId != taskId) continue

                val subs = item.optJSONArray("submissions") ?: return false
                for (j in 0 until subs.length()) {
                    val sub = subs.optJSONObject(j) ?: continue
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
            false
        } catch (_: Exception) {
            // オフライン・タイムアウト等はそのまま通知を出す
            false
        }
    }
}
