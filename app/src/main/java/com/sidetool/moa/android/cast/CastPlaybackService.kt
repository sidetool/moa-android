package com.sidetool.moa.android.cast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.sidetool.moa.android.MainActivity
import java.util.UUID

/** The phone streams bytes to the selected TV even after its screen turns off.
 * No credentials, media names or network addresses enter intents or notifications. */
class CastPlaybackService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    internal class Lease(private val app: Context, val stop: (userEnded: Boolean) -> Unit) : AutoCloseable {
        val id: String = UUID.randomUUID().toString()
        private val handler = Handler(Looper.getMainLooper())
        private val expired = Runnable { if (active === this) stop(false) }
        private val cpu = app.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MOA:TV")
            .apply { setReferenceCounted(false) }

        // Renew only after a heartbeat succeeds. No indefinite orphan wake lock.
        fun renew() {
            if (active !== this) return
            cpu.acquire(95_000L)
            handler.removeCallbacks(expired)
            handler.postDelayed(expired, 90_000L)
        }

        override fun close() {
            if (active !== this) return
            active = null
            handler.removeCallbacks(expired)
            if (cpu.isHeld) runCatching { cpu.release() }
            app.stopService(Intent(app, CastPlaybackService::class.java))
        }
    }

    companion object {
        private const val CHANNEL = "moa_tv"
        private const val STOP = "com.sidetool.moa.android.STOP_CAST"
        private var active: Lease? = null

        internal fun begin(context: Context, stop: (userEnded: Boolean) -> Unit): Lease {
            check(active == null)
            val app = context.applicationContext
            val owner = Lease(app, stop)
            active = owner
            try {
                owner.renew()
                app.startForegroundService(Intent(app, CastPlaybackService::class.java))
                return owner
            } catch (failure: RuntimeException) {
                owner.close()
                throw failure
            }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val owner = active
        if (owner == null) {
            stopSelf(startId)
            return START_NOT_STICKY
        }
        if (intent?.action == STOP) {
            if (intent.identifier == owner.id) owner.stop(true)
            return START_NOT_STICKY
        }
        val notifications = getSystemService(NotificationManager::class.java)
        notifications.createNotificationChannel(NotificationChannel(CHANNEL, "TV 스트리밍", NotificationManager.IMPORTANCE_LOW))
        val options = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val show = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), options)
        val end = PendingIntent.getService(this, 0, Intent(this, CastPlaybackService::class.java)
            .setAction(STOP).setIdentifier(owner.id), options)
        val notification = Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("MOA")
            .setContentText("TV로 영상을 전송하고 있어요.")
            .setCategory(Notification.CATEGORY_TRANSPORT)
            .setContentIntent(show)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, android.R.drawable.ic_menu_close_clear_cancel),
                "연결 종료", end).build())
            .build()
        try {
            startForeground(23, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } catch (_: RuntimeException) {
            owner.stop(false)
            stopSelf(startId)
        }
        return START_NOT_STICKY
    }
}
