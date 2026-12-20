package com.sidetool.moa.android.cast

import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.view.ContextThemeWrapper
import androidx.activity.ComponentActivity
import androidx.mediarouter.app.MediaRouteChooserDialog
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastDevice
import com.google.android.gms.cast.MediaError
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.SessionManager
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.sidetool.moa.android.DeviceRuntime
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val UNAVAILABLE = "Google Cast를 시작하지 못했어요. Google Play 서비스를 확인해 주세요."
private const val NETWORK = "휴대폰과 TV를 같은 Wi-Fi에 연결해 주세요. VPN이나 게스트 네트워크에서는 연결이 제한될 수 있어요."
private const val PLAYBACK = "TV에서 재생을 시작할 수 없어요. 네트워크와 영상 형식을 확인해 주세요."
private const val LOST = "TV 연결이 끊겼어요. 다시 연결해 주세요."

/** One connection per player. The SDK, dialog, lease and WebView events are main-thread owned. */
internal class CastController(
    private val activity: ComponentActivity,
    private val runtime: DeviceRuntime,
    private val onPlaybackStarted: () -> Unit,
    private val emit: (JSONObject) -> Unit
) : AutoCloseable {
    private val connectivity = activity.getSystemService(ConnectivityManager::class.java)
    private var current: Connection? = null
    val busy get() = current != null

    fun command(request: JSONObject) {
        val id = request.optString("sessionId")
        val token = request.optString("token")
        if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}")) || !token.matches(Regex("[A-Za-z0-9_-]{43}"))) return
        val cmd = request.optString("command")
        val previous = current
        if (cmd == "connect") {
            if (previous?.matches(id, token) == true) return
            previous?.finish("ended")
            val start = request.optDouble("position", 0.0).takeIf { it.isFinite() && it >= 0 } ?: 0.0
            val connection = Connection(id, token, request.optString("title"), start)
            current = connection
            connection.begin()
        } else if (previous?.matches(id, token) == true) {
            if (cmd == "stop") previous.finish("ended") else previous.control(cmd, request)
        }
    }

    override fun close() {
        current?.finish("ended", notify = false)
    }

    private inner class Connection(
        val id: String,
        val token: String,
        val title: String,
        var position: Double
    ) : SessionManagerListener<CastSession> {
        private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        private val active get() = current === this
        private var timeout: Job? = null
        private var picker: MediaRouteChooserDialog? = null
        private var manager: SessionManager? = null
        private var session: CastSession? = null
        private var client: RemoteMediaClient? = null
        private var lease: CastPlaybackService.Lease? = null
        private var link: CastLink? = null
        private var networkCallback: ConnectivityManager.NetworkCallback? = null
        private var mediaUrl: String? = null
        private var loaded = false
        private var playingOnTv = false
        private var live = false
        private var paused = false
        private var name = "Chromecast"
        private var duration = 0.0
        private var volume = 1.0
        private val mediaEvents = object : RemoteMediaClient.Callback() {
            override fun onStatusUpdated() = update()
            override fun onMediaError(error: MediaError) = fail(PLAYBACK)
        }

        private fun identity() = JSONObject().put("sessionId", id).put("token", token)
        fun matches(sid: String, grant: String) = sid == id && token == grant

        private fun send(state: String, message: String? = null) {
            val event = identity().put("state", state).put("name", name).put("message", message)
            if (playingOnTv) event.put("position", position).put("duration", duration)
                .put("paused", paused).put("volume", volume)
            emit(event)
        }

        fun begin() {
            send("connecting")
            timeout = scope.launch {
                delay(85_000L)
                fail("TV 연결 시간이 초과됐어요. 다시 시도해 주세요.")
            }
            runCatching {
                if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(activity) != ConnectionResult.SUCCESS) {
                    fail(UNAVAILABLE)
                    return
                }
                // Do not initialize Play services on startup or during local playback.
                CastContext.getSharedInstance(activity.applicationContext, Dispatchers.IO.asExecutor())
                    .addOnCompleteListener { task ->
                        if (!active) return@addOnCompleteListener
                        if (!task.isSuccessful) fail(UNAVAILABLE)
                        else runCatching { choose(task.result) }.onFailure { fail(UNAVAILABLE) }
                    }
            }.onFailure { fail(UNAVAILABLE) }
        }

        private fun choose(context: CastContext) {
            check(!activity.isFinishing && !activity.isDestroyed)
            val selector = checkNotNull(context.mergedSelector)
            check(!selector.isEmpty)
            manager = context.sessionManager.also {
                it.addSessionManagerListener(this, CastSession::class.java)
            }
            // Use the AndroidX picker with the selector owned by CastContext, so
            // the SDK starts the receiver session for the user's selected route.
            val theme = ContextThemeWrapper(activity, androidx.appcompat.R.style.Theme_AppCompat_NoActionBar)
            val dialog = object : MediaRouteChooserDialog(theme) {
                override fun onFilterRoute(route: MediaRouter.RouteInfo): Boolean {
                    if (!super.onFilterRoute(route)) return false
                    val device = route.extras?.let { CastDevice.getFromBundle(it) }
                    return device == null || device.hasCapability(CastDevice.CAPABILITY_VIDEO_OUT)
                }
            }
            picker = dialog
            dialog.routeSelector = selector
            dialog.setOnCancelListener { if (active && session == null) finish("cancelled") }
            dialog.show()
        }

        override fun onSessionStarting(session: CastSession) {
            if (active && this.session == null) this.session = session
        }

        override fun onSessionStarted(session: CastSession, sessionId: String) {
            if (!active || (this.session != null && this.session !== session) || client != null) return
            this.session = session
            picker?.dismiss()
            picker = null
            scope.launch {
                try {
                    val device = checkNotNull(session.castDevice)
                    name = device.friendlyName.take(128).ifBlank { "Chromecast" }
                    val route = CastLink.current(connectivity, device.inetAddress) ?: return@launch fail(NETWORK)
                    link = route
                    watchNetwork()
                    lease = CastPlaybackService.begin(activity) { userEnded ->
                        if (userEnded) finish("ended") else fail(LOST)
                    }
                    val media = runtime.cast("open", identity().put("host", route.host).put("receiver", route.receiver))
                    if (!active || !session.isConnected) return@launch fail(LOST)
                    val load = route.load(media, token, title, position)
                    val remote = checkNotNull(session.remoteMediaClient)
                    client = remote
                    mediaUrl = media.getString("url")
                    duration = media.optDouble("duration", 0.0).takeIf { it.isFinite() && it > 0 } ?: 0.0
                    live = media.getBoolean("live")
                    remote.registerCallback(mediaEvents)
                    remote.load(load).setResultCallback { result ->
                        if (!active) return@setResultCallback
                        if (result.status.isSuccess) {
                            loaded = true
                            update()
                        } else fail(PLAYBACK)
                    }
                    // Also sample while paused. Cast status callbacks alone don't
                    // report elapsed time or changes made with the TV's remote.
                    launch {
                        while (isActive) {
                            delay(1000)
                            update()
                        }
                    }
                    while (isActive) {
                        delay(25_000L)
                        if (CastLink.current(connectivity, session.castDevice?.inetAddress) != route) return@launch fail(NETWORK)
                        runtime.cast("heartbeat", identity())
                        lease?.renew()
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: SecurityException) {
                    fail("Android 설정에서 로컬 네트워크 접근을 허용해 주세요.")
                } catch (_: Exception) {
                    fail(if (playingOnTv) LOST else PLAYBACK)
                }
            }
        }

        private fun watchNetwork() {
            val listener = object : ConnectivityManager.NetworkCallback() {
                override fun onLost(network: Network) {
                    scope.launch { if (network == link?.network) fail(NETWORK) }
                }
                override fun onAvailable(network: Network) {
                    scope.launch { if (network != link?.network) fail(NETWORK) }
                }
                override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
                    scope.launch {
                        if (network == link?.network && properties.linkAddresses.none { it.address.hostAddress == link?.host })
                            fail(NETWORK)
                    }
                }
            }
            connectivity.registerDefaultNetworkCallback(listener)
            networkCallback = listener
        }

        private fun owns(remote: RemoteMediaClient): Boolean {
            val expected = mediaUrl ?: return false
            val info = remote.mediaInfo ?: return false
            return info.contentId == expected || info.contentUrl == expected
        }

        private fun update() {
            if (!active || !loaded) return
            val remote = client ?: return
            val cast = session ?: return
            try {
                val state = remote.playerState
                if (state == MediaStatus.PLAYER_STATE_IDLE) {
                    when (remote.idleReason) {
                        MediaStatus.IDLE_REASON_FINISHED -> {
                            if (!live && duration > 0) position = duration
                            finish("ended")
                        }
                        MediaStatus.IDLE_REASON_ERROR -> fail(PLAYBACK)
                        MediaStatus.IDLE_REASON_INTERRUPTED, MediaStatus.IDLE_REASON_CANCELED ->
                            finish("ended", stopReceiver = false)
                    }
                    return
                }
                if (!owns(remote)) {
                    if (playingOnTv && remote.mediaInfo != null) finish("ended", stopReceiver = false)
                    return
                }
                val value = when (state) {
                    MediaStatus.PLAYER_STATE_PLAYING -> "playing"
                    MediaStatus.PLAYER_STATE_PAUSED -> "paused"
                    MediaStatus.PLAYER_STATE_BUFFERING, MediaStatus.PLAYER_STATE_LOADING -> "buffering"
                    else -> return
                }
                if (value != "buffering") {
                    timeout?.cancel()
                    if (!playingOnTv) runCatching { onPlaybackStarted() }
                    playingOnTv = true
                    paused = value == "paused"
                }
                if (!live && remote.streamDuration > 0) duration = remote.streamDuration / 1000.0
                if (!live && remote.approximateStreamPosition >= 0)
                    position = remote.approximateStreamPosition / 1000.0
                val v = cast.volume
                if (v.isFinite() && v in 0.0..1.0) volume = if (cast.isMute) 0.0 else v
                send(value)
            } catch (_: Exception) { fail(LOST) }
        }

        fun control(command: String, data: JSONObject) {
            if (!active || !playingOnTv) return
            val remote = client ?: return
            val cast = session ?: return
            try {
                if (!owns(remote)) return
                when (command) {
                    "play" -> remote.play()
                    "pause" -> remote.pause()
                    "seek" -> {
                        val time = data.optDouble("position")
                        if (live || !time.isFinite() || duration <= 0) return
                        remote.seek(MediaSeekOptions.Builder()
                            .setPosition((time.coerceIn(0.0, duration) * 1000).toLong()).build())
                    }
                    "volume" -> {
                        val level = data.optDouble("volume")
                        if (!level.isFinite()) return
                        cast.setVolume(level.coerceIn(0.0, 1.0))
                        if (level > 0 && cast.isMute) cast.setMute(false)
                    }
                }
            } catch (_: Exception) { fail(LOST) }
        }

        override fun onSessionStartFailed(session: CastSession, error: Int) = fail(NETWORK)
        override fun onSessionEnding(session: CastSession) = Unit
        override fun onSessionEnded(session: CastSession, error: Int) {
            if (this.session === session) finish(if (playingOnTv) "ended" else "error",
                if (playingOnTv) null else PLAYBACK, stopReceiver = false)
        }
        override fun onSessionResuming(session: CastSession, sessionId: String) = Unit
        override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) {
            if (this.session === session) update()
        }
        override fun onSessionResumeFailed(session: CastSession, error: Int) = fail(LOST)
        override fun onSessionSuspended(session: CastSession, reason: Int) {
            if (this.session === session) fail(LOST)
        }

        private fun fail(message: String) = finish("error", message)

        fun finish(state: String, message: String? = null, stopReceiver: Boolean = true, notify: Boolean = true) {
            if (!active) return
            current = null
            scope.cancel()
            runCatching { picker?.dismiss() }
            networkCallback?.let { runCatching { connectivity.unregisterNetworkCallback(it) } }
            runCatching { manager?.removeSessionManagerListener(this, CastSession::class.java) }
            runCatching { client?.unregisterCallback(mediaEvents) }
            runCatching {
                if (session != null && manager?.currentCastSession === session) {
                    // A different sender may have taken over the Default Receiver.
                    val ours = !loaded || client?.let { it.mediaInfo == null || owns(it) } == true
                    manager?.endCurrentSession(stopReceiver && ours)
                }
            }
            runCatching { lease?.close() }
            // Finish even if the page is navigating or the Activity has just died.
            val device = runtime
            val body = identity()
            CoroutineScope(Dispatchers.IO).launch { runCatching { device.cast("close", body) } }
            if (notify) send(state, message)
        }
    }
}
