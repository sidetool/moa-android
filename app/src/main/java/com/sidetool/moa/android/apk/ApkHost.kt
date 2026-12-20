package com.sidetool.moa.android.apk

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.os.Process
import org.json.JSONArray
import org.json.JSONObject
import java.io.Closeable
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipFile
import kotlin.concurrent.thread

private fun ByteArray.hex() = joinToString("") { "%02x".format(it.toInt() and 255) }
private const val MiB = 1024 * 1024

/** Private interface to the embedded server. APK code never runs in this process. */
class ApkHost(private val context: Context) : Closeable {
    private val storage = File(context.noBackupFilesDir, "apk").canonicalFile.also {
        check(!Process.isIsolated() && (it.isDirectory || it.mkdir()))
    }
    val directory = storage.absolutePath
    val secret = ByteArray(32).also(SecureRandom()::nextBytes).hex()
    private val listener = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    val port = listener.localPort
    private val workers = ThreadPoolExecutor(4, 4, 20, TimeUnit.SECONDS, ArrayBlockingQueue(4))
    private val timer = Executors.newSingleThreadScheduledExecutor()

    init {
        thread(name = "moa-apk-host", isDaemon = true) {
            while (!listener.isClosed) {
                val peer = runCatching { listener.accept() }.getOrNull() ?: break
                try {
                    workers.execute { peer.use { runCatching { handle(it) } } }
                } catch (_: java.util.concurrent.RejectedExecutionException) {
                    peer.close()
                }
            }
        }
    }

    override fun close() {
        listener.close()
        workers.shutdown()
        timer.shutdown()
    }

    private fun handle(socket: Socket) {
        socket.soTimeout = 2000
        val input = DataInputStream(socket.getInputStream())
        val token = ByteArray(64).also { input.readFully(it) }
        if (!MessageDigest.isEqual(token, secret.toByteArray())) return
        val output = DataOutputStream(socket.getOutputStream())
        val request = input.readJson(2048)
        socket.soTimeout = 70_000
        val deadline = timer.schedule({ socket.close() }, 75, TimeUnit.SECONDS)
        try {
            when (request.getString("op")) {
                "status" -> invoke(null, socket)
                "inspect" -> {
                    val info = runCatching { inspect(verifiedFile(request)) }.getOrNull()
                    output.sendJson(info ?: JSONObject().put("error", "apk_signature_or_manifest_invalid"))
                }
                "invoke" -> invoke(verifiedFile(request), socket)
            }
        } finally {
            deadline.cancel(false)
        }
    }

    private fun verifiedFile(request: JSONObject): File {
        val digest = request.getString("digest")
        val id = request.getString("id")
        require(listOf(id, digest).all { it.matches(Regex("[a-f0-9]{64}")) })
        val file = File(storage, "$id-$digest.apk")
        require(file.canonicalFile == file && file.isFile && file.length() in 1..32L * MiB)
        val actual = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(32768)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                actual.update(buffer, 0, n)
            }
        }
        require(actual.digest().hex() == digest)
        return file
    }

    @Suppress("DEPRECATION")
    private fun inspect(file: File): JSONObject {
        ZipFile(file).use { zip ->
            require(zip.size() in 1..10000 && zip.getEntry("classes.dex") != null)
            var remaining = 64L * MiB
            val seen = mutableSetOf<String>()
            for (item in zip.entries()) {
                require(seen.add(item.name) && !item.name.startsWith("lib/") && item.size in 0..remaining)
                remaining -= item.size
            }
        }
        val flags = PackageManager.GET_META_DATA or PackageManager.GET_CONFIGURATIONS or
            PackageManager.GET_SIGNING_CERTIFICATES
        val info = requireNotNull(context.packageManager.getPackageArchiveInfo(file.absolutePath, flags))
        require(info.reqFeatures?.any { it.name == "tachiyomi.animeextension" } == true)
        val signers = requireNotNull(info.signingInfo?.apkContentsSigners).map {
            MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).hex()
        }.sorted()
        require(signers.isNotEmpty())
        val pkg = info.packageName
        val name = requireNotNull(info.applicationInfo?.metaData?.getString("tachiyomi.animeextension.class"))
        val entry = when {
            name.startsWith(".") -> pkg + name
            '.' !in name -> "$pkg.$name"
            else -> name
        }
        require(entry.length in 2..512 && entry.matches(Regex("[A-Za-z_$][A-Za-z0-9_$.]+")))
        return JSONObject().put("pkg", pkg).put("code", info.longVersionCode).put("version", info.versionName)
            .put("entry", entry).put("signers", JSONArray(signers))
    }

    // Select DEX by the same central directory used to inspect the signed archive.
    // Only pipes cross the Binder boundary. Isolated UIDs need no file access.
    private fun sendDex(file: File, output: DataOutputStream) {
        ZipFile(file).use { zip ->
            val dex = zip.entries().asSequence().filter {
                it.name.matches(Regex("classes([2-9]|[1-9][0-9]+)?[.]dex"))
            }.sortedWith(compareBy({ it.name.length }, { it.name })).toList()
            require(dex.size in 1..64)
            output.writeInt(dex.size)
            var remaining = 64L * MiB
            val bytes = ByteArray(32768)
            for (item in dex) {
                require(item.size in 1..remaining)
                remaining -= item.size
                output.writeInt(item.size.toInt())
                zip.getInputStream(item).use { input ->
                    var left = item.size
                    while (left > 0) {
                        val count = input.read(bytes, 0, minOf(left, bytes.size.toLong()).toInt())
                        require(count > 0)
                        output.write(bytes, 0, count)
                        left -= count
                    }
                    require(input.read() == -1)
                }
            }
        }
    }

    private fun invoke(file: File?, socket: Socket) {
        val bound = CompletableFuture<IApkRunner>()
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, service: IBinder) {
                bound.complete(IApkRunner.Stub.asInterface(service))
            }
            override fun onServiceDisconnected(name: ComponentName) { bound.cancel(false) }
            override fun onBindingDied(name: ComponentName) { bound.cancel(false) }
            override fun onNullBinding(name: ComponentName) { bound.cancel(false) }
        }
        val instance = UUID.randomUUID().toString().replace("-", "")
        check(context.bindIsolatedService(Intent(context, ApkService::class.java), Context.BIND_AUTO_CREATE,
            instance, context.mainExecutor, connection))
        val released = AtomicBoolean()
        fun release() {
            if (released.compareAndSet(false, true)) context.unbindService(connection)
        }
        // A guest can stop draining its input. Unbind independently of both pipe-copy threads.
        val watchdog = timer.schedule({ release() }, 75, TimeUnit.SECONDS)
        try {
            val runner = bound.get(10, TimeUnit.SECONDS)
            val incoming = ParcelFileDescriptor.createPipe()
            val outgoing = ParcelFileDescriptor.createPipe()
            try {
                runner.run(incoming[0], outgoing[1])
                incoming[0].close()
                outgoing[1].close()
                // Relay bytes only. Never parse guest parcels, give it a TCP socket or pass it the token.
                thread(name = "moa-apk-output", isDaemon = true) {
                    try {
                        ParcelFileDescriptor.AutoCloseInputStream(outgoing[0]).use {
                            it.copyTo(socket.getOutputStream())
                        }
                    } catch (_: java.io.IOException) {
                        // The caller disconnected or the service exited.
                    } finally {
                        runCatching { socket.shutdownOutput() }
                    }
                }
                DataOutputStream(ParcelFileDescriptor.AutoCloseOutputStream(incoming[1])).use { pipe ->
                    if (file == null) pipe.writeInt(0) else sendDex(file, pipe)
                    socket.getInputStream().copyTo(pipe)
                }
            } finally {
                for (fd in incoming + outgoing) runCatching { fd.close() }
            }
        } finally {
            watchdog.cancel(false)
            release()
        }
    }
}

internal fun DataInputStream.readJson(max: Int): JSONObject {
    val size = readInt()
    require(size in 1..max)
    val bytes = ByteArray(size)
    readFully(bytes)
    return JSONObject(String(bytes, Charsets.UTF_8))
}

internal fun DataOutputStream.sendJson(value: JSONObject) {
    val bytes = value.toString().toByteArray()
    require(bytes.size in 1..8 * MiB)
    writeInt(bytes.size)
    write(bytes)
    flush()
}
