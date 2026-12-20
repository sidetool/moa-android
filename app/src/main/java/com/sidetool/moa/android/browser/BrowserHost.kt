package com.sidetool.moa.android.browser

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.os.IBinder
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.system.StructTimeval
import android.util.Base64
import java.io.DataInputStream
import java.io.DataOutputStream
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

internal object BrowserHost {
    // Both endpoints are private descriptors. Page data never goes through
    // WebView JavaScript interfaces, public URLs, the clipboard or Logcat.
    fun evaluate(context: Context, packet: String): String {
        val data = Base64.decode(packet, Base64.NO_WRAP)
        require(data.size <= 540 * 1024)
        val ready = CompletableFuture<IBrowser>()
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, value: IBinder) {
                ready.complete(IBrowser.Stub.asInterface(value))
            }
            override fun onServiceDisconnected(name: ComponentName) {
                ready.completeExceptionally(IllegalStateException())
            }
        }
        val intent = Intent(context, SourceBrowserService::class.java)
        check(context.bindService(intent, connection, Context.BIND_AUTO_CREATE))
        try {
            val browser = ready.get(8, TimeUnit.SECONDS)
            val (parent, child) = ParcelFileDescriptor.createSocketPair()
            parent.use {
                child.use { browser.evaluate(child) }
                val timeout = StructTimeval.fromMillis(95000)
                Os.setsockoptTimeval(parent.fileDescriptor, OsConstants.SOL_SOCKET, OsConstants.SO_RCVTIMEO, timeout)
                Os.setsockoptTimeval(parent.fileDescriptor, OsConstants.SOL_SOCKET, OsConstants.SO_SNDTIMEO, timeout)
                val output = DataOutputStream(ParcelFileDescriptor.AutoCloseOutputStream(parent))
                val input = DataInputStream(ParcelFileDescriptor.AutoCloseInputStream(parent))
                output.writeInt(data.size)
                output.write(data)
                output.flush()
                val size = input.readInt()
                require(size in 2..4 * 1024 * 1024)
                return Base64.encodeToString(ByteArray(size).also { input.readFully(it) }, Base64.NO_WRAP)
            }
        } finally { context.unbindService(connection) }
    }
}
