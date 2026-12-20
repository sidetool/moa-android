package com.sidetool.moa.android

import android.content.Context
import android.util.Log
import com.sidetool.moa.android.browser.BrowserHost
import com.sidetool.moa.android.apk.ApkHost
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.zip.ZipInputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject

internal fun randomKey() = ByteArray(32).also { SecureRandom().nextBytes(it) }
    .joinToString("") { "%02x".format(it) }

internal class DeviceRuntime private constructor(
    private val process: Process,
    val origin: String,
    private val key: String,
    val mediaDir: File,
    val stopped: Deferred<Unit>
) {
    val cookie get() = "moa_device=$key"
    val alive get() = process.isAlive && !stopped.isCompleted

    // The page can prepare or revoke a ticket, but never choose a socket or a receiver.
    // A second, native-only credential check authorizes the three loopback controls.
    suspend fun cast(command: String, body: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        require(command == "open" || command == "heartbeat" || command == "close")
        check(alive)
        val http = URL("$origin/android/cast/$command").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            http.connectTimeout = 3000
            http.readTimeout = 6000
            http.instanceFollowRedirects = false
            http.useCaches = false
            http.setRequestProperty("Cookie", cookie)
            http.setRequestProperty("X-Moa-Cast", key)
            http.setRequestProperty("Content-Type", "application/json")
            http.requestMethod = "POST"
            http.doOutput = true
            val bytes = body.toString().toByteArray()
            http.setFixedLengthStreamingMode(bytes.size)
            http.outputStream.use { it.write(bytes) }
            check(http.responseCode in 200..299)
            if (command == "open") http.inputStream.bufferedReader().use { JSONObject(it.readText()) }
            else JSONObject()
        } finally { http.disconnect() }
    }

    suspend fun scan(directory: String = "imported", type: String = "series", label: String = "기기에서 가져온 영상") = withContext(Dispatchers.IO) {
        val body = JSONObject().put("directory", directory).put("type", type).put("label", label).toString().toByteArray()
        val http = URL("$origin/android/import").openConnection(Proxy.NO_PROXY) as HttpURLConnection
        try {
            http.connectTimeout = 3000
            http.readTimeout = 120_000
            http.instanceFollowRedirects = false
            http.setRequestProperty("Cookie", cookie)
            http.setRequestProperty("X-Moa-Import", key)
            http.requestMethod = "POST"
            http.setRequestProperty("Content-Type", "application/json")
            http.doOutput = true
            http.setFixedLengthStreamingMode(body.size)
            http.outputStream.use { it.write(body) }
            check(http.responseCode == 200) { "Import failed (HTTP ${http.responseCode})" }
        } finally { http.disconnect() }
    }

    companion object {
        private var current: DeviceRuntime? = null
        private var extensions: ApkHost? = null

        // PR_SET_PDEATHSIG follows the thread that started the child. A pooled
        // IO thread can retire while the user is still watching a video.
        private val launcher = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
        // Another Activity can connect while start() is suspended on the provider.
        private val opening = Mutex()
        suspend fun open(context: Context, webEngine: Deferred<Boolean>): DeviceRuntime = withContext(launcher) {
            opening.withLock {
                current?.takeIf { it.alive } ?: start(context.applicationContext, webEngine).also { current = it }
            }
        }

        // Only packaged application resources are replaceable. All user data
        // (including the DB, downloads and imported videos) stays outside this tree.
        private fun install(ctx: Context): File {
            val root = File(ctx.noBackupFilesDir, "runtime").apply { mkdirs() }
            val revision = ctx.assets.open("revision.txt").bufferedReader().use { it.readText().trim() }
            require(revision.matches(Regex("[0-9a-f]{64}")))
            val target = File(root, revision)
            val checks = JSONObject(ctx.assets.open("runtime-checks.json").bufferedReader().use { it.readText() })
            fun complete(dir: File): Boolean {
                if (!dir.isDirectory) return false
                val hash = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(32 * 1024)
                for (path in checks.keys()) {
                    val resource = File(dir, path)
                    if (!resource.isFile) return false
                    resource.inputStream().use { stream ->
                        while (true) {
                            val n = stream.read(buffer)
                            if (n < 0) break
                            hash.update(buffer, 0, n)
                        }
                    }
                    if (hash.digest().toHexString() != checks.getString(path)) return false
                }
                return true
            }
            val intact = try { complete(target) } catch (_: IOException) { false }
            if (!intact) {
                val stage = File(root, "unpacking")
                if (stage.exists()) check(stage.deleteRecursively())
                check(stage.mkdir())
                ZipInputStream(ctx.assets.open("runtime.zip").buffered(128 * 1024)).use { zip ->
                    // One buffer for the whole archive, including thousands of small JS files.
                    val buffer = ByteArray(64 * 1024)
                    var previousDir: File? = null
                    while (true) {
                        val entry = zip.nextEntry ?: break
                        require(!entry.name.startsWith('/') && ".." !in entry.name.split('/'))
                        val dest = File(stage, entry.name)
                        if (entry.isDirectory) dest.mkdirs() else {
                            val dir = dest.parentFile!!
                            if (dir != previousDir) {
                                dir.mkdirs()
                                previousDir = dir
                            }
                            dest.outputStream().use { out ->
                                while (true) {
                                    val n = zip.read(buffer)
                                    if (n < 0) break
                                    out.write(buffer, 0, n)
                                }
                            }
                        }
                        zip.closeEntry()
                    }
                }
                check(complete(stage))
                // Only replace assets from this APK. The user's database and
                // installed extensions are outside the revision directory.
                if (target.exists()) check(target.deleteRecursively())
                check(stage.renameTo(target))
            }
            return target
        }

        private suspend fun start(ctx: Context, webEngine: Deferred<Boolean>): DeviceRuntime {
            val home = ctx.noBackupFilesDir.canonicalFile
            val imported = File(home, "media/imported")
            if (current == null) {
                // Only a fresh app process can know no picker is still writing to a stage.
                home.listFiles()?.filter { it.name.matches(Regex("folder-[0-9a-f]{64}\\.part")) }
                    ?.forEach { it.deleteRecursively() }
                imported.listFiles()?.filter { it.isFile && it.name.startsWith("import-") && it.name.endsWith(".part") }
                    ?.forEach { it.delete() }
            }
            val lib = ctx.applicationInfo.nativeLibraryDir
            val runtime = install(ctx)
            val secret = randomKey()
            val apk = extensions ?: ApkHost(ctx).also { extensions = it }
            val builder = ProcessBuilder("$lib/libmoa.so", "apps/server/dist/android.js")
                .directory(runtime).redirectErrorStream(true)
            builder.environment().apply {
                put("HOME", home.path)
                put("TMPDIR", ctx.cacheDir.path)
                put("NODE_ENV", "production")
                put("MOA_VERSION", "0.1.4")
                put("MOA_ANDROID_VERSION", BuildConfig.VERSION_NAME)
                put("MOA_ANDROID_ROOT", home.path)
                put("MOA_ANDROID_KEY", secret)
                put("MOA_ANDROID_BROWSER", "pending")
                put("MOA_ANDROID_APK_DIR", apk.directory)
                put("MOA_ANDROID_APK_PORT", apk.port.toString())
                put("MOA_ANDROID_APK_SECRET", apk.secret)
                put("MOA_BYEDPI_BINARY", "$lib/libciadpi.so")
                if (File(lib, "libmoaytdlp.so").canExecute()) {
                    put("MOA_SHORTS_EXTRACTOR", "$lib/libmoaytdlp.so")
                    put("MOA_SHORTS_EXTRACTOR_MODE", "auto")
                }
                put("MOA_FFMPEG", "$lib/libffmpeg.so")
                put("MOA_FFPROBE", "$lib/libffprobe.so")
                put("LD_LIBRARY_PATH", lib)
            }
            val child = builder.start()
            val ready = java.util.concurrent.CompletableFuture<Int>()
            val stopped = CompletableDeferred<Unit>()
            kotlin.concurrent.thread(name = "moa-runtime", isDaemon = true) {
                try {
                    child.inputStream.bufferedReader().useLines { lines ->
                        lines.forEach { line ->
                            if (line == "MOA_TRANSFER 1" || line == "MOA_TRANSFER 0") {
                                TransferService.setActive(ctx, "download-" + child.hashCode(), line.endsWith('1'))
                            } else if (line.startsWith("MOA_WEB ") && ready.isDone) {
                                val id = line.substringAfter(' ').substringBefore(' ')
                                if (id.matches(Regex("[a-f0-9-]{36}"))) {
                                    val result = runCatching { BrowserHost.evaluate(ctx, line.substringAfter("$id ")) }
                                        .getOrDefault("e30=")
                                    child.outputStream.write("$id $result\n".toByteArray())
                                    child.outputStream.flush()
                                }
                            } else if (line.startsWith("MOA_READY ")) {
                                line.substringAfter(' ').toIntOrNull()?.takeIf { it in 1025..65535 }?.let { ready.complete(it) }
                            } else if (BuildConfig.DEBUG && !ready.isDone) {
                                Log.d("MoaBoot", line.take(360))
                            }
                        }
                    }
                } finally {
                    TransferService.setActive(ctx, "download-" + child.hashCode(), false)
                    ready.completeExceptionally(IllegalStateException("MOA runtime stopped"))
                    if (child.isAlive) child.destroyForcibly()
                    stopped.complete(Unit)
                }
            }
            try {
                // Node can load its modules while Android initializes the WebView provider.
                // The first byte on our private pipe precedes any source-browser traffic.
                child.outputStream.write(if (webEngine.await()) 1 else 0)
                child.outputStream.flush()
                // Remove obsolete packaged files while the new server starts.
                runtime.parentFile?.listFiles()?.filter { it != runtime && it.name.matches(Regex("[0-9a-f]{64}")) }
                    ?.forEach { it.deleteRecursively() }
                val port = ready.get(45, java.util.concurrent.TimeUnit.SECONDS)
                return DeviceRuntime(child, "http://127.0.0.1:$port", secret, imported, stopped)
            } catch (e: Exception) {
                child.destroyForcibly()
                throw e
            }
        }
    }
}
