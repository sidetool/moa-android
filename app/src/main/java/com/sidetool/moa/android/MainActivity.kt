package com.sidetool.moa.android

import android.annotation.SuppressLint
import android.Manifest
import android.app.PictureInPictureParams
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.util.Rational
import android.view.Gravity
import android.view.View
import android.webkit.*
import android.widget.FrameLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.SystemBarStyle
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.sidetool.moa.android.cast.CastController
import com.sidetool.moa.android.updates.AppUpdater
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val dark = Color.rgb(9, 9, 11)
    private lateinit var stage: FrameLayout
    private lateinit var container: FrameLayout
    private var cover: View? = null
    private var web: WebView? = null
    private var runtime: DeviceRuntime? = null
    private var restoredPage: String? = null
    private var custom: View? = null
    private var playerInsets = Insets.NONE
    private val playerLayout = View.OnLayoutChangeListener { view, _, _, _, _, _, _, _, _ ->
        if (view === custom) sendPlayerBounds()
    }
    private var orientationBeforePlayback: Int? = null
    private var fullScreenCallback: WebChromeClient.CustomViewCallback? = null
    private var connecting = false
    private var cast: CastController? = null
    private val castNotificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}
    private var updates: AppUpdater? = null
    private var awaitingUpdate: String? = null
    private var permissionReturned = false
    private val installPermission = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        // Some Settings activities return RESULT_CANCELED even after granting access.
        permissionReturned = true
        continueUpdate()
    }
    private val files = DeviceFiles(this, { runtime }) { name, payload ->
        event(name, payload.toString())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        restoredPage = savedInstanceState?.getString("moa.page")
        awaitingUpdate = savedInstanceState?.getString("moa.update")
        permissionReturned = savedInstanceState?.getBoolean("moa.updateReturned") == true
        // ComponentActivity can still be STARTED during Activity.onPostResume.
        // Finish the Settings round trip only when the lifecycle actually reaches RESUMED.
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onResume(owner: LifecycleOwner) {
                updates?.resumed(this@MainActivity)
                continueUpdate()
            }
        })
        enableEdgeToEdge(SystemBarStyle.dark(dark), SystemBarStyle.dark(dark))
        // Keep the first dot centered on the whole window, independent of the WebView insets.
        if (Build.VERSION.SDK_INT >= 31) splashScreen.setOnExitAnimationListener { it.remove() }
        else window.setBackgroundDrawableResource(R.color.moa_icon_background)
        stage = FrameLayout(this)
        container = FrameLayout(this).also { it.setBackgroundColor(dark) }
        stage.addView(container)
        setContentView(stage)
        ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
            val system = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            val pip = isInPictureInPictureMode
            val padding = when {
                pip -> Insets.NONE
                custom != null -> insets.getInsets(WindowInsetsCompat.Type.ime())
                else -> insets.getInsets(system or WindowInsetsCompat.Type.ime())
            }
            view.setPadding(padding.left, padding.top, padding.right, padding.bottom)

            // Hidden system bars still reserve gesture strips. Treating those as
            // visible bars lifts the controls even when the whole frame is usable.
            val safe = if (custom != null && !pip) {
                insets.inset(padding.left, padding.top, padding.right, padding.bottom)
                    .getInsets(system)
            } else Insets.NONE
            if (safe != playerInsets) {
                playerInsets = safe
                sendPlayerBounds()
            }
            WindowInsetsCompat.CONSUMED
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val view = web?.takeIf { it.url != null } ?: return finish()
                view.evaluateJavascript("window.moaHandleBack?.() === true") { handled ->
                    if (handled == "true" || web !== view) return@evaluateJavascript
                    when {
                        custom != null -> closeFullscreen()
                        view.canGoBack() -> view.goBack()
                        else -> finish()
                    }
                }
            }
        })
        connect(animate = savedInstanceState == null)
    }

    private fun connect(animate: Boolean = false) {
        if (connecting || isFinishing || isDestroyed) return
        connecting = true
        releaseWebView()
        // Start runtime I/O on its dedicated launcher while the UI thread prepares WebView.
        val webEngine = (application as MoaApplication).prepareWebView()
        val opening = lifecycleScope.async(start = CoroutineStart.UNDISPATCHED) {
            DeviceRuntime.open(applicationContext, webEngine)
        }
        replaceCover(MoaIntroView(this, animate))
        lifecycleScope.launch {
            try {
                webEngine.await()
                if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)
                if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                    connecting = false
                    showRetry(webView = true)
                    return@launch
                }
                val view = WebView(this@MainActivity)
                web = view
                view.setBackgroundColor(dark)
                container.addView(view, 0)
                val server = opening.await()
                runtime = server
                CookieManager.getInstance().apply {
                    setAcceptCookie(true)
                    setCookie(server.origin, server.cookie + "; Path=/; HttpOnly; SameSite=Strict") { ok ->
                        if (!isDestroyed && web === view && runtime === server) {
                            connecting = false
                            if (ok) runCatching { showWeb(server, view) }.onFailure { showRetry(webView = true) }
                            else showRetry()
                        }
                    }
                }
            } catch (e: Exception) {
                if (BuildConfig.DEBUG) android.util.Log.e("MoaBoot", "Startup failed", e)
                connecting = false
                showRetry(webView = web == null)
            }
        }
    }

    private fun replaceCover(next: View?) {
        cover?.let(stage::removeView)
        cover = next
        if (next != null) stage.addView(next)
    }

    private fun showRetry(webView: Boolean = false) {
        if (isFinishing || isDestroyed) return
        replaceCover(TextView(this).apply {
            setBackgroundColor(dark)
            gravity = Gravity.CENTER
            setTextColor(Color.WHITE)
            textSize = 16f
            text = if (webView) "화면을 열지 못했어요.\nAndroid System WebView를 업데이트한 뒤\n눌러서 다시 시도해 주세요."
                else "MOA를 시작하지 못했어요.\n눌러서 다시 시도해 주세요."
            setOnClickListener { connect() }
        })
    }

    private fun reveal(view: WebView) {
        val current = cover ?: return
        // React has committed. Crossfade as soon as that frame can be drawn, even mid-intro.
        view.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                if (web !== view || current !== cover || !current.isClickable || isDestroyed) return
                current.isClickable = false
                reportFullyDrawn()
                if (current is MoaIntroView) current.revealHome { if (cover === current) replaceCover(null) }
                else replaceCover(null)
            }
        })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(server: DeviceRuntime, view: WebView) {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(true)
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, false)
        WebViewCompat.addWebMessageListener(view, "MoaDevice", setOf(server.origin)) { source, message, origin, main, _ ->
            if (source !== web || !main || origin.toString() != server.origin || !server.alive) return@addWebMessageListener
            runCatching {
                when (val body = message.data ?: return@addWebMessageListener) {
                    "ready" -> reveal(view)
                    "importMedia" -> files.importMedia()
                    "pickMediaFolder" -> files.pickMediaFolder()
                    "pluginFolder" -> files.pluginFolder()
                    "landscape" -> if (custom != null && orientationBeforePlayback == null) {
                        orientationBeforePlayback = requestedOrientation
                        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    }
                    else -> if (body.length < 12 * 1024 * 1024) {
                        val request = JSONObject(body)
                        when (request.optString("action")) {
                            "appUpdate" -> if (body.length <= 1024) {
                                val updater = (application as MoaApplication).appUpdates
                                updates = updater
                                updater.command(this@MainActivity, request)
                                continueUpdate()
                            }
                            "cast" -> if (body.length <= 4096) {
                                val controller = cast ?: CastController(this@MainActivity, server, ::offerCastNotifications) { detail ->
                                    if (view === web) event("moa:cast", detail.toString())
                                }.also { cast = it }
                                controller.command(request)
                            }
                            "pip" -> pictureInPicture(request)
                            "importFolder" -> files.importFolder(request)
                            "exportSubtitle" -> files.exportSubtitle(request)
                        }
                    }
                }
            }.onFailure { Toast.makeText(this, "요청을 완료하지 못했어요.", Toast.LENGTH_SHORT).show() }
        }
        fun local(url: Uri) = url.scheme == "http" && url.encodedAuthority == server.origin.removePrefix("http://")
        view.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (local(url)) return false
                if (!request.isForMainFrame) return url.scheme !in setOf("https", "about", "data", "blob")
                if (request.hasGesture()) external(url)
                return true
            }
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val uri = request.url
                if (local(uri) && server.alive) return null
                if (!request.isForMainFrame && uri.scheme in setOf("https", "about", "data", "blob")) return null
                return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))
            }
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                if (view === web) connect()
                return true
            }
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (view !== web || !request.isForMainFrame) return
                if (!server.alive) connect()
                else if (cover is MoaIntroView) showRetry()
            }
        }
        view.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams) =
                files.choose(callback, params)

            override fun onCreateWindow(view: WebView, dialog: Boolean, gesture: Boolean, result: android.os.Message): Boolean {
                if (!gesture) return false
                val opener = WebView(this@MainActivity)
                opener.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                        if (local(request.url)) view.loadUrl(request.url.toString()) else external(request.url)
                        v.post { v.destroy() }
                        return true
                    }
                }
                (result.obj as WebView.WebViewTransport).webView = opener
                result.sendToTarget()
                return true
            }

            override fun onShowCustomView(full: View, callback: CustomViewCallback) {
                if (custom != null) { callback.onCustomViewHidden(); return }
                custom = full
                fullScreenCallback = callback
                full.addOnLayoutChangeListener(playerLayout)
                container.addView(full)
                view.visibility = View.INVISIBLE
                updateSystemBars()
            }
            override fun onHideCustomView() = closeFullscreen()
        }
        lifecycleScope.launch {
            server.stopped.await()
            if (web !== view || isFinishing || isDestroyed) return@launch
            releaseWebView()
            showRetry()
        }
        view.postDelayed({
            if (web === view && cover is MoaIntroView && cover?.isClickable == true) showRetry(webView = server.alive)
        }, 20000L)
        val route = restoredPage ?: "/"
        restoredPage = null
        view.loadUrl(server.origin + route)
    }

    // A density change needs a new WebView. Some providers report the new DPR
    // but keep painting at the old scale, clipping the right and bottom edges.
    // Keep a local route, never cookies, form input, search text or the old port.
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putString("moa.update", awaitingUpdate)
        outState.putBoolean("moa.updateReturned", permissionReturned)
        val origin = runtime?.origin ?: return
        val page = web?.url?.takeIf { it.startsWith("$origin/") }?.let(Uri::parse) ?: return
        val path = page.encodedPath ?: return
        if (!path.matches(Regex("/[a-zA-Z0-9_-]+(/[a-zA-Z0-9_-]+)*")) || path.startsWith("/api/")) return
        val suffix = when {
            path == "/settings" && page.fragment?.matches(Regex("[a-zA-Z0-9_-]+")) == true -> "#" + page.fragment
            path.startsWith("/watch/") && page.getQueryParameter("location") == "saved" -> "?location=saved"
            else -> ""
        }
        outState.putString("moa.page", path + suffix)
    }

    private fun external(url: Uri) {
        if (url.scheme == "https" || url.scheme == "http") {
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE)) }
        }
    }

    private fun pictureInPicture(message: JSONObject) {
        if (cast?.busy == true) return
        val width = message.optInt("width")
        val height = message.optInt("height")
        val aspect = if (width > 0 && height > 0 && width.toDouble() / height in 0.42..2.38)
            Rational(width, height) else Rational(16, 9)
        if (!packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE) ||
            !enterPictureInPictureMode(PictureInPictureParams.Builder().setAspectRatio(aspect).build())) {
            Toast.makeText(this, "이 기기에서 PIP를 열 수 없어요.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun closeFullscreen() {
        val full = custom ?: return
        full.removeOnLayoutChangeListener(playerLayout)
        custom = null
        playerInsets = Insets.NONE
        sendPlayerBounds()
        orientationBeforePlayback?.let { requestedOrientation = it }
        orientationBeforePlayback = null
        container.removeView(full)
        web?.visibility = View.VISIBLE
        fullScreenCallback?.onCustomViewHidden()
        fullScreenCallback = null
        updateSystemBars()
    }

    // WebView rounds its viewport to whole CSS pixels. At fractional density,
    // a 2000px window can be reported as 2002px and crop the right/bottom edge.
    private fun sendPlayerBounds() {
        val safe = playerInsets
        event("moa:player-insets", JSONObject()
            .put("left", safe.left).put("top", safe.top)
            .put("right", safe.right).put("bottom", safe.bottom)
            .put("width", custom?.width ?: 0).put("height", custom?.height ?: 0).toString())
    }

    private fun updateSystemBars() {
        if (!isInPictureInPictureMode) {
            val controller = WindowCompat.getInsetsController(window, container)
            if (custom != null) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_DEFAULT
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
        ViewCompat.requestApplyInsets(container)
    }

    private fun event(name: String, json: String) {
        web?.evaluateJavascript("window.dispatchEvent(new CustomEvent('$name',{detail:JSON.parse(${JSONObject.quote(json)})}))", null)
    }

    internal fun showAppUpdate(state: JSONObject) {
        val server = runtime ?: return
        if (server.alive && web?.url?.startsWith(server.origin + "/") == true)
            event("moa:app-update", state.toString())
    }

    internal fun canCheckAppUpdates() = !isFinishing && !isDestroyed && web != null &&
        lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)

    internal fun canInstallAppUpdate(): Boolean {
        if (!canCheckAppUpdates() || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) ||
            isInPictureInPictureMode || custom != null) return false
        val url = web?.url ?: return false
        val origin = runtime?.origin ?: return false
        return url.startsWith(origin + "/") && Uri.parse(url).pathSegments.firstOrNull() !in setOf("watch", "shorts")
    }

    internal fun allowAppUpdates(tag: String): Boolean {
        if (!canInstallAppUpdate() || awaitingUpdate != null) return false
        awaitingUpdate = tag
        permissionReturned = false
        return runCatching {
            installPermission.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
        }.onFailure { awaitingUpdate = null }.isSuccess
    }

    private fun continueUpdate() {
        val tag = awaitingUpdate ?: return
        val updater = updates ?: return
        if (!permissionReturned || !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) return
        awaitingUpdate = null
        permissionReturned = false
        updater.permissionResult(this, tag)
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        event("moa:pip", isInPictureInPictureMode.toString())
        updateSystemBars()
    }

    // Ask only after playback actually starts on a TV. Declining leaves the
    // player's controls available and must not cancel the transfer.
    private fun offerCastNotifications() {
        if (Build.VERSION.SDK_INT < 33 || !hasWindowFocus() ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        val prefs = getSharedPreferences("cast", MODE_PRIVATE)
        if (prefs.getBoolean("offered_notifications", false)) return
        castNotificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        prefs.edit().putBoolean("offered_notifications", true).apply()
    }

    override fun onStop() {
        updates?.stopped(this)
        if (!isInPictureInPictureMode) web?.onPause()
        super.onStop()
    }

    override fun onResume() {
        super.onResume()
        if (runtime?.alive == false) connect() else web?.onResume()
    }

    private fun releaseWebView() {
        cast?.close()
        cast = null
        files.cancel()
        closeFullscreen()
        web?.let { container.removeView(it); it.destroy() }
        web = null
    }

    override fun onDestroy() {
        replaceCover(null)
        releaseWebView()
        super.onDestroy()
    }
}
