package com.sidetool.moa.android.apk

import android.app.Service
import android.content.Intent
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import dalvik.system.InMemoryDexClassLoader
import eu.kanade.tachiyomi.animesource.AnimeSource
import eu.kanade.tachiyomi.animesource.AnimeSourceFactory
import eu.kanade.tachiyomi.animesource.model.*
import eu.kanade.tachiyomi.animesource.online.AnimeHttpSource
import eu.kanade.tachiyomi.network.NetworkHelper
import java.io.DataInputStream
import java.io.DataOutputStream
import java.lang.reflect.Proxy
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import org.json.JSONArray
import org.json.JSONObject
import uy.kohesive.injekt.Injekt
import uy.kohesive.injekt.api.InjektRegistrar
import uy.kohesive.injekt.api.InjektScope
import uy.kohesive.injekt.api.get

/** One call per isolated UID. Never accept a path, a host socket, or a reusable callback. */
class ApkService : Service() {
    private val used = AtomicBoolean()

    override fun onBind(intent: Intent): IApkRunner.Stub {
        check(Process.isIsolated())
        return object : IApkRunner.Stub() {
            override fun run(input: ParcelFileDescriptor, output: ParcelFileDescriptor) {
                check(Process.isIsolated() && used.compareAndSet(false, true))
                thread(name = "moa-source") {
                    try {
                        Looper.prepare()
                        DataInputStream(ParcelFileDescriptor.AutoCloseInputStream(input)).use { reader ->
                            DataOutputStream(ParcelFileDescriptor.AutoCloseOutputStream(output)).use { writer ->
                                try {
                                    writer.sendJson(call(reader, writer))
                                } catch (failure: Throwable) {
                                    val causes = generateSequence(failure) { it.cause }.take(12).toList()
                                    val code = when {
                                        causes.any { it is kotlinx.coroutines.TimeoutCancellationException } -> "apk_request_timeout"
                                        causes.any { it is LinkageError || it is UnsupportedOperationException } -> "apk_android_feature_unsupported"
                                        causes.any { it is java.io.IOException } -> "apk_network_failed"
                                        else -> "apk_request_failed"
                                    }
                                    runCatching { writer.sendJson(JSONObject().put("error", code)) }
                                }
                            }
                        }
                    } finally {
                        Process.killProcess(Process.myPid())
                    }
                }
            }
        }
    }

    private fun call(input: DataInputStream, output: DataOutputStream): JSONObject {
        check(Process.isIsolated())
        var remaining = 64 * 1024 * 1024
        val count = input.readInt()
        require(count in 0..64)
        val dex = Array(count) {
            val size = input.readInt()
            require(size in 1..remaining)
            remaining -= size
            val buffer = ByteBuffer.allocateDirect(size)
            val chunk = ByteArray(32768)
            while (buffer.hasRemaining()) {
                val count = minOf(chunk.size, buffer.remaining())
                input.readFully(chunk, 0, count)
                buffer.put(chunk, 0, count)
            }
            buffer.flip()
            buffer
        }
        val request = if (count == 0) JSONObject() else input.readJson(3 * 1024 * 1024)
        val context = GuestApplication(this, JSONObject(request.optString("state", "{}")))
        // AndroidX Startup runs in the main process, not here. Cookie domain checks need the bundled suffix list.
        okhttp3.OkHttp.initialize(applicationContext)
        val network = NetworkHelper(input, output)
        val json = Json { ignoreUnknownKeys = true; isLenient = true }
        val registrar = Proxy.newProxyInstance(classLoader, arrayOf(InjektRegistrar::class.java)) { _, method, params ->
            if (method.name == "hasFactory") true else when (params?.firstOrNull()) {
                NetworkHelper::class.java -> network
                Json::class.java -> json
                android.app.Application::class.java, android.content.Context::class.java -> context
                else -> throw UnsupportedOperationException()
            }
        } as InjektRegistrar
        Injekt = InjektScope(registrar)
        if (count == 0) {
            check(Injekt.get<NetworkHelper>() === network)
            val prefs = context.getSharedPreferences("probe", MODE_PRIVATE)
            check(prefs.edit().putBoolean("available", true).commit() && prefs.getBoolean("available", false))
            return JSONObject().put("isolated", true)
        }
        val loader = InMemoryDexClassLoader(dex, classLoader)
        Thread.currentThread().contextClassLoader = loader
        val type = loader.loadClass(request.getString("entry"))
        require(type.classLoader === loader)
        val instance = type.getConstructor().newInstance()
        val loaded = when (instance) {
            is AnimeSourceFactory -> instance.createSources()
            is AnimeSource -> listOf(instance)
            else -> throw UnsupportedOperationException()
        }
        require(loaded.size in 1..1000 && loaded.all { it is AnimeHttpSource })
        val sources = loaded.filterIsInstance<AnimeHttpSource>().associateBy { it.id.toString() }
        require(sources.size == loaded.size)
        val params = request.getJSONObject("params")
        val result = runBlocking {
            withTimeout(55_000) {
                when (val method = request.getString("method")) {
                    "preferences" -> context.settings(sources.getValue(params.getString("sourceId")), params.optJSONObject("changes"))
                    else -> invoke(sources, method, params)
                }
            }
        }
        if (request.getString("method") == "videos" && result is JSONArray) {
            for (i in 0 until result.length()) {
                val video = result.getJSONObject(i)
                val headers = video.getJSONObject("headers")
                if (headers.keys().asSequence().none { it.equals("Cookie", true) }) {
                    network.cookies(video.getString("url"))?.let { headers.put("Cookie", it) }
                }
            }
        }
        return JSONObject().put("result", result).put("state", context.exportState().toString())
    }

    private inline fun initialized(fallback: String, read: () -> String) = try { read() } catch (_: UninitializedPropertyAccessException) { fallback }
    private fun work(anime: SAnime, fallbackUrl: String = "", fallbackTitle: String = "") = JSONObject()
        .put("url", initialized(fallbackUrl) { anime.url }).put("title", initialized(fallbackTitle) { anime.title })
        .put("author", anime.author).put("description", anime.description).put("genre", anime.genre)
        .put("status", anime.status).put("cover", anime.thumbnail_url)
    private suspend fun invoke(sources: Map<String, AnimeHttpSource>, method: String, input: JSONObject): Any {
        if (method == "describe") return JSONArray(sources.values.map { JSONObject().put("id", it.id.toString())
            .put("name", it.name).put("lang", it.lang).put("baseUrl", it.baseUrl).put("supportsLatest", it.supportsLatest) })
        val source = sources[input.getString("sourceId")] ?: error("unknown_source")
        val anime = SAnime.create().apply { url = input.optString("workUrl"); title = input.optString("title", "Work") }
        return when (method) {
            "filters" -> sourceFilters(source.getFilterList(), JSONArray())
            "list" -> {
                val page = input.optInt("page", 1); require(page in 1..100000)
                val filters = source.getFilterList()
                val changes = input.optJSONArray("filters") ?: JSONArray()
                val definitions = sourceFilters(filters, changes)
                val mode = if (input.optString("query").isNotEmpty()) "search" else input.optString("mode", if (changes.length() > 0) "search" else "popular")
                val result = when (mode) {
                    "popular" -> source.getPopularAnime(page)
                    "latest" -> { require(source.supportsLatest); source.getLatestUpdates(page) }
                    "search" -> source.getSearchAnime(page, input.optString("query"), filters)
                    else -> error("unsupported_method")
                }
                require(result.animes.size <= 5000)
                JSONObject().put("items", JSONArray(result.animes.map(::work))).put("hasNextPage", result.hasNextPage)
                    .put("browse", JSONObject().put("activeMode", mode)
                        .put("availableModes", JSONArray(if (source.supportsLatest) listOf("popular", "latest", "search") else listOf("popular", "search")))
                        .put("filters", definitions))
            }
            "detail" -> {
                val details = work(source.getAnimeDetails(anime), anime.url, anime.title)
                val result = source.getEpisodeList(anime)
                require(result.size <= 100000)
                details.put("episodes", JSONArray(result.map { JSONObject().put("url", it.url).put("title", it.name).put("number", it.episode_number.toDouble())
                    .put("scanlator", it.scanlator).put("uploadedAt", it.date_upload) }))
            }
            "videos" -> {
                val episode = SEpisode.create().apply { url = input.getString("episodeUrl"); name = input.optString("title", "Episode") }
                val hasHosterApi = source.javaClass.methods.any {
                    it.name == "getHosterList" && it.declaringClass != AnimeHttpSource::class.java && it.parameterTypes.firstOrNull() == SEpisode::class.java
                }
                val result = if (hasHosterApi) {
                    val hosters = source.getHosterList(episode); require(hosters.size <= 50)
                    hosters.flatMap { it.videoList ?: source.getVideoList(it) }
                } else source.getVideoList(episode)
                require(result.size <= 100)
                // API14 videoUrl is nullable: resolve only when the extension returned a deferred URL.
                JSONArray(result.map { candidate ->
                    val video = if (candidate.initialized) candidate else source.resolveVideo(candidate) ?: error("video_resolution_failed")
                    val url = video.videoUrl.takeIf { it.isNotBlank() && it != "null" } ?: source.getVideoUrl(video)
                    val uri = java.net.URI(url)
                    val local = video.usesHttpServer() || uri.host?.let { it == "localhost" || it == "[::1]" || it == "::1" || it.startsWith("127.") } == true
                    val headers = JSONObject(); video.headers?.forEach { (key, value) -> headers.put(key, value) }
                    JSONObject().put("url", url).put("quality", video.quality).put("headers", headers).put("requiresRuntime", local)
                        .put("subtitles", JSONArray(video.subtitleTracks.map { JSONObject().put("url", it.url).put("label", it.lang) }))
                        .put("audio", JSONArray(video.audioTracks.map { JSONObject().put("url", it.url).put("label", it.lang) }))
                })
            }
            else -> error("unsupported_method")
        }
    }
}
