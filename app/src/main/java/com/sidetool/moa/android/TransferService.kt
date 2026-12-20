package com.sidetool.moa.android

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder

/** Only user-initiated transfers keep the app in the foreground. No title,
 * URL, or extension name is placed in a notification or an Intent. */
class TransferService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "다운로드", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notice = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle("MOA")
            .setContentText("기기에 파일을 저장하고 있어요.")
            .setOngoing(true)
            .setProgress(0, 0, true)
            .setContentIntent(open)
            .build()
        try {
            startForeground(7, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } catch (_: RuntimeException) { stopSelf() }
        return START_NOT_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) { stopSelf() }

    companion object {
        private const val CHANNEL = "moa_transfers"
        private val owners = mutableSetOf<String>()

        @Synchronized fun setActive(context: Context, reason: String, active: Boolean) {
            val intent = Intent(context, TransferService::class.java)
            if (active) {
                if (owners.isEmpty()) {
                    // Android may forbid foreground starts when restoring a queue in
                    // the background. The DB retains interrupted jobs for retry.
                    if (runCatching { context.startForegroundService(intent) }.isFailure) return
                }
                owners.add(reason)
            } else if (owners.remove(reason) && owners.isEmpty()) {
                context.stopService(intent)
            }
        }
    }
}
