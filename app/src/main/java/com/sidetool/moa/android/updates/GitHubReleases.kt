package com.sidetool.moa.android.updates

import com.sidetool.moa.android.BuildConfig
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONException
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

internal data class Feed(val found: Boolean, val release: Release?, val etag: String?)

/** No app cookies, accounts, extension headers or API credentials. All I/O runs off the UI thread. */
internal class GitHubReleases {
    private val client by lazy {
        OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(12, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()
    }
    private val running = AtomicReference<Call?>()

    fun cancel() { running.get()?.cancel() }

    private fun request(url: String) = Request.Builder().url(url)
        .header("User-Agent", "MOA-Android/" + BuildConfig.VERSION_NAME)

    private fun <T> execute(job: Job, request: Request, seconds: Long, consume: (Response) -> T): T {
        val call = client.newCall(request)
        call.timeout().timeout(seconds, TimeUnit.SECONDS)
        running.set(call)
        try {
            job.ensureActive()
            return call.execute().use { reply ->
                if (reply.code == 429 || reply.code == 403 &&
                    (reply.header("X-RateLimit-Remaining") == "0" || reply.header("Retry-After") != null))
                    throw UpdateFailure("rate-limited")
                consume(reply)
            }
        } finally {
            running.compareAndSet(call, null)
        }
    }

    fun check(job: Job, channel: String, installed: Version, cache: Feed?): Feed {
        val selector = ReleaseSelector(channel, installed)
        for (page in 1..5) {
            val url = "https://api.github.com/repos/$REPOSITORY/releases?per_page=50&page=$page"
            val builder = request(url).header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
            if (page == 1) cache?.etag?.let { builder.header("If-None-Match", it) }
            val result = execute(job, builder.build(), 25) { reply ->
                when {
                    reply.code == 304 && page == 1 && cache?.etag != null -> cache
                    // GitHub also returns 404 before the public repository has been opened.
                    reply.code == 404 && page == 1 && cache?.found != true -> Feed(false, null, null)
                    reply.code != 200 -> throw UpdateFailure("unavailable")
                    else -> {
                        val bytes = ByteArrayOutputStream()
                        val buf = ByteArray(16 * 1024)
                        reply.body.byteStream().use { input ->
                            while (true) {
                                job.ensureActive()
                                val n = input.read(buf)
                                if (n < 0) break
                                if (bytes.size() + n > 5 * 1024 * 1024) invalidRelease()
                                bytes.write(buf, 0, n)
                            }
                        }
                        try {
                            selector.accept(JSONArray(bytes.toString("UTF-8")))
                        } catch (_: JSONException) { invalidRelease() }
                        if (reply.header("Link")?.contains("rel=\"next\"") == true) null
                        else Feed(selector.found, selector.update(), reply.header("ETag")?.takeIf {
                            page == 1 && it.length <= 256 && it.all { c -> c.code in 32..126 }
                        })
                    }
                }
            }
            if (result != null) return result
        }
        // Never decide on an update from an incomplete listing.
        invalidRelease()
    }

    fun download(job: Job, release: Release, part: File, progress: (Long) -> Unit) {
        val hosts = setOf("release-assets.githubusercontent.com", "objects.githubusercontent.com",
            "github-releases.githubusercontent.com")
        var url = release.url.toHttpUrl()
        repeat(5) {
            val next = execute(job, request(url.toString()).header("Accept-Encoding", "identity").build(), 900) { reply ->
                if (reply.code in setOf(301, 302, 303, 307, 308)) {
                    val target = reply.header("Location")?.let { url.resolve(it) } ?: invalidRelease()
                    if (!target.isHttps || target.port != 443 || target.host !in hosts ||
                        target.username.isNotEmpty() || target.password.isNotEmpty()) invalidRelease()
                    return@execute target
                }
                if (reply.code != 200) throw UpdateFailure("unavailable")
                val length = reply.body.contentLength()
                if (length >= 0 && length != release.size) throw UpdateFailure("incomplete")
                val buffer = ByteArray(128 * 1024)
                var received = 0L
                reply.body.byteStream().use { input ->
                    try {
                        part.outputStream().use { output ->
                            while (true) {
                                job.ensureActive()
                                val n = try { input.read(buffer) }
                                    catch (_: IOException) { throw UpdateFailure("incomplete") }
                                if (n < 0) break
                                received += n
                                if (received > release.size) throw UpdateFailure("integrity")
                                output.write(buffer, 0, n)
                                progress(received)
                            }
                            output.fd.sync()
                        }
                    } catch (_: IOException) { throw UpdateFailure("storage") }
                }
                if (received != release.size) throw UpdateFailure("incomplete")
                null
            }
            if (next == null) return
            url = next
        }
        invalidRelease()
    }
}
