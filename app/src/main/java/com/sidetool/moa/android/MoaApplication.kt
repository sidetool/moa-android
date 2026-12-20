package com.sidetool.moa.android

import android.app.Application
import android.os.Process
import android.webkit.WebView
import androidx.annotation.MainThread
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.webkit.WebViewOutcomeReceiver
import androidx.webkit.WebViewStartUpConfig
import androidx.webkit.WebViewStartUpResult
import androidx.webkit.WebViewStartupException
import com.sidetool.moa.android.updates.AppUpdater
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor

class MoaApplication : Application() {
    internal val appUpdates by lazy { AppUpdater(this) }
    private var webEngine: Deferred<Boolean>? = null

    override fun onCreate() {
        super.onCreate()
        if (Process.isIsolated()) return
        if (getProcessName().endsWith(":source")) WebView.setDataDirectorySuffix("sources")
        if (getProcessName() == packageName) prepareWebView()
    }

    /** Share provider initialization with the runtime. The result is optional source-browser support. */
    @MainThread
    fun prepareWebView(): Deferred<Boolean> {
        webEngine?.takeUnless { it.isCancelled }?.let { return it }
        val ready = CompletableDeferred<Boolean>()
        webEngine = ready
        val config = WebViewStartUpConfig.Builder(Dispatchers.IO.asExecutor()).build()
        try {
            WebViewCompat.startUpWebView(this, config, object :
                WebViewOutcomeReceiver<WebViewStartUpResult, WebViewStartupException> {
                override fun onResult(result: WebViewStartUpResult) {
                    val features = listOf(WebViewFeature.MULTI_PROFILE, WebViewFeature.PROXY_OVERRIDE,
                        WebViewFeature.GET_COOKIE_INFO)
                    ready.complete(runCatching { features.all(WebViewFeature::isFeatureSupported) }.getOrDefault(false))
                }
                override fun onError(error: WebViewStartupException) {
                    ready.completeExceptionally(error)
                }
            })
        } catch (error: Exception) {
            ready.completeExceptionally(error)
        }
        return ready
    }
}
