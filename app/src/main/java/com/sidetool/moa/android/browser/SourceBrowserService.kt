package com.sidetool.moa.android.browser

import android.annotation.SuppressLint
import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.*
import android.webkit.*
import androidx.webkit.*
import java.io.DataInputStream
import java.io.DataOutputStream
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener

/**
 * A separate WebView data directory and a disposable profile keep third-party
 * pages away from the application. Only an authenticated, policy-checked HTTPS
 * tunnel may reach the network. The page never receives a JavaScript bridge.
 */
class SourceBrowserService : Service() {
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val binder = object : IBrowser.Stub() {
        override fun evaluate(channel: ParcelFileDescriptor) {
            worker.execute { channel.use { runCatching { exchange(it) } } }
        }
    }
    override fun onBind(intent: Intent) = binder
    override fun onDestroy() { worker.shutdown(); super.onDestroy() }

    private fun exchange(channel: ParcelFileDescriptor) {
        val input = DataInputStream(ParcelFileDescriptor.AutoCloseInputStream(channel))
        val output = DataOutputStream(ParcelFileDescriptor.AutoCloseOutputStream(channel))
        val size = input.readInt()
        require(size in 2..540 * 1024)
        val request = JSONObject(ByteArray(size).also { input.readFully(it) }.decodeToString())
        val timeout = request.getLong("timeoutMs").coerceIn(1, 90000)
        val result = CompletableFuture<JSONObject>()
        val task = Visit(request, result)
        main.post { runCatching { task.start() }.onFailure { task.fail("source_browser_unavailable") } }
        val text = try { result.get(timeout, TimeUnit.MILLISECONDS) }
            catch (_: Exception) { task.fail("source_request_timeout"); result.get() }
            finally { main.post { task.dispose() } }
        val bytes = text.toString().toByteArray().takeIf { it.size <= 4 * 1024 * 1024 }
            ?: JSONObject().put("error", "source_body_limit").toString().toByteArray()
        output.writeInt(bytes.size)
        output.write(bytes)
        output.flush()
    }

    private inner class Visit(val request: JSONObject, val result: CompletableFuture<JSONObject>) {
        private val profile = "moa_" + UUID.randomUUID().toString().replace("-", "")
        private val url = request.getString("url")
        private val proxy = request.getJSONObject("proxy")
        private var view: WebView? = null
        private var round = 0
        private val target = Uri.parse(url)
        private val verify = request.optBoolean("verifySession")
        private var failure: String? = null
        private fun sameOrigin(page: Uri) = page.scheme == "https" && page.userInfo == null &&
            page.host.equals(target.host, true) && page.port.coercePort() == target.port.coercePort()
        private fun Int.coercePort() = if (this < 0) 443 else this

        fun fail(code: String) { result.complete(JSONObject().put("error", code)) }
        fun dispose() {
            round++
            view?.let { it.stopLoading(); it.destroy() }
            view = null
            runCatching { ProfileStore.getInstance().deleteProfile(profile) }
        }

        fun start() {
            require(target.scheme == "https" && !target.host.isNullOrBlank())
            check(WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE))
            check(WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE))
            check(WebViewFeature.isFeatureSupported(WebViewFeature.GET_COOKIE_INFO))
            // A killed process can leave profiles behind. Never reuse one.
            val store = ProfileStore.getInstance()
            store.allProfileNames.filter { it.startsWith("moa_") }.forEach { runCatching { store.deleteProfile(it) } }
            val server = proxy.getString("server")
            require(server.matches(Regex("""http://127\.0\.0\.1:[0-9]{1,5}""")))
            val config = ProxyConfig.Builder().addProxyRule(server).removeImplicitRules().build()
            ProxyController.getInstance().setProxyOverride(config, mainExecutor) {
                if (!result.isDone) runCatching { navigate() }.onFailure { fail("source_browser_failed") }
            }
        }

        @SuppressLint("SetJavaScriptEnabled")
        private fun navigate() {
            val browser = WebView(this@SourceBrowserService)
            view = browser
            WebViewCompat.setProfile(browser, profile)
            val cookies = WebViewCompat.getProfile(browser).cookieManager
            val settings = browser.settings
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowContentAccess = false
            settings.allowFileAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.setSupportMultipleWindows(true)
            val headers = request.getJSONObject("headers")
            val additional = mutableMapOf<String, String>()
            for (name in headers.keys()) {
                if (name.equals("user-agent", true)) settings.userAgentString = headers.getString(name)
                else additional[name] = headers.getString(name)
            }
            browser.webViewClient = object : WebViewClient() {
                override fun onReceivedHttpAuthRequest(v: WebView, handler: HttpAuthHandler, host: String, realm: String) {
                    if ((host == "127.0.0.1" || host == proxy.getString("server").removePrefix("http://")) &&
                        realm == proxy.getString("username"))
                        handler.proceed(realm, proxy.getString("password"))
                    else handler.cancel()
                }
                override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest): Boolean {
                    if (req.isForMainFrame && (verify || headers.length() > 0) && !sameOrigin(req.url)) {
                        fail("source_redirect_denied")
                        return true
                    }
                    return req.url.scheme != "https"
                }
                override fun onReceivedHttpError(v: WebView, req: WebResourceRequest, res: WebResourceResponse) {
                    if (!req.isForMainFrame) return
                    failure = when (res.statusCode) {
                        401 -> "source_auth_required"
                        403 -> "source_auth_forbidden"
                        429 -> "source_rate_limited"
                        else -> "source_http_failed"
                    }
                }
                override fun onReceivedError(v: WebView, req: WebResourceRequest, error: WebResourceError) {
                    if (req.isForMainFrame) fail("source_connection_failed")
                }
                override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail): Boolean {
                    view = null
                    v.destroy()
                    fail("source_browser_failed")
                    return true
                }
                override fun onPageStarted(v: WebView, page: String, favicon: android.graphics.Bitmap?) {
                    round++
                    failure = null
                }
                override fun onPageFinished(v: WebView, page: String) {
                    if (result.isDone || page != v.url || Uri.parse(page).scheme != "https") return
                    if (verify && !sameOrigin(Uri.parse(page))) return fail("source_redirect_denied")
                    failure?.let { code ->
                        // A transient interstitial may immediately trigger a fresh navigation.
                        // Never report its error document as an authenticated session.
                        val visit = round
                        main.postDelayed({ if (round == visit && !result.isDone) fail(code) }, 3000L)
                        return
                    }
                    val key = profile + "_" + (++round)
                    val code = request.getString("script")
                    val script = """(() => {
                        const send = value => { window['$key'] = JSON.stringify(value) };
                        Promise.resolve().then(() => (0,eval)(${JSONObject.quote(code)}))
                           .then(value => send({result:value ?? null}))
                           .catch(() => send({error:'source_browser_failed'}));
                    })()"""
                    v.evaluateJavascript(script, null)
                    poll(v, cookies, key, round)
                }
            }
            val saved = request.optJSONObject("sessionState")?.optJSONArray("cookies")
            val count = saved?.length() ?: 0
            fun load() { if (!result.isDone && view === browser) browser.loadUrl(url, additional) }
            if (saved == null || count == 0) load()
            else {
                var left = count
                for (index in 0 until count) {
                    val row = saved.getJSONObject(index)
                    val line = buildString {
                        append(row.getString("name") + "=" + row.getString("value") + "; Path=" + row.getString("path"))
                        if (row.getString("domain").startsWith(".")) append("; Domain=" + row.getString("domain"))
                        if (row.getBoolean("secure")) append("; Secure")
                        if (row.getBoolean("httpOnly")) append("; HttpOnly")
                        val expires = row.getLong("expires")
                        if (expires >= 0) append("; Max-Age=" + (expires - System.currentTimeMillis() / 1000).coerceAtLeast(0))
                    }
                    cookies.setCookie(url, line) { if (--left == 0) load() }
                }
            }
        }

        private fun poll(browser: WebView, cookies: CookieManager, key: String, visit: Int) {
            main.postDelayed({
                if (result.isDone || visit != round || view !== browser) return@postDelayed
                browser.evaluateJavascript("window['$key'] ?? null") { raw ->
                    if (result.isDone || visit != round) return@evaluateJavascript
                    if (raw == null || raw == "null") return@evaluateJavascript poll(browser, cookies, key, visit)
                    runCatching {
                        val response = JSONObject(JSONTokener(raw).nextValue() as String)
                        if (response.has("result") && browser.url?.let { sameOrigin(Uri.parse(it)) } == true)
                            response.put("session", snapshot(cookies, browser.settings.userAgentString))
                        result.complete(response)
                    }.onFailure { fail("source_browser_failed") }
                }
            }, 120L)
        }

        private fun snapshot(cookies: CookieManager, agent: String): JSONObject {
            val entries = JSONArray()
            val lines = CookieManagerCompat.getCookieInfo(cookies, url)
            for (line in lines.take(96)) {
                val parts = line.split(';').map { it.trim() }
                val attributes = parts.drop(1).associate { it.substringBefore('=').lowercase() to it.substringAfter('=', "") }
                val pair = parts.first()
                if (!pair.contains('=')) continue
                val expires = when {
                    "max-age" in attributes -> System.currentTimeMillis() / 1000 +
                        (attributes["max-age"]?.toLongOrNull()?.coerceAtMost(365L * 86400) ?: continue)
                    "expires" in attributes -> runCatching {
                        ZonedDateTime.parse(attributes.getValue("expires").replace('-', ' '),
                            DateTimeFormatter.RFC_1123_DATE_TIME).toEpochSecond()
                    }.getOrNull() ?: continue
                    else -> -1L
                }
                entries.put(JSONObject().put("name",pair.substringBefore('=')).put("value",pair.substringAfter('='))
                    .put("domain", attributes["domain"] ?: target.host).put("path",attributes["path"] ?: "/")
                    .put("secure","secure" in attributes).put("httpOnly","httponly" in attributes).put("expires",expires))
            }
            return JSONObject().put("cookies",entries).put("userAgent",agent).put("engine","Android WebView")
        }
    }
}
