package eu.kanade.tachiyomi.network

import android.util.Base64
import com.sidetool.moa.android.apk.readJson
import com.sidetool.moa.android.apk.sendJson
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.IOException
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.json.JSONArray
import org.json.JSONObject

/** Source-compatible client. Network policy and proxy selection stay in MOA's embedded server. */
class NetworkHelper(input: DataInputStream, output: DataOutputStream) {
    private val transport = Transport(input, output)
    val client = OkHttpClient.Builder().addInterceptor(transport).build()
    internal fun cookies(url: String) = url.toHttpUrlOrNull()?.let(transport::cookiesFor)
    val cloudflareClient: OkHttpClient get() = client
    fun defaultUserAgentProvider(): String = "Mozilla/5.0"
}

private class Transport(
    private val input: DataInputStream,
    private val output: DataOutputStream,
) : Interceptor {
    private val cookies = linkedMapOf<Triple<String, String, String>, Cookie>()

    @Synchronized
    fun cookiesFor(url: HttpUrl) = cookies.values.filter { it.expiresAt > System.currentTimeMillis() && it.matches(url) }
        .joinToString("; ") { "${it.name}=${it.value}" }.takeIf { it.length in 1..8192 }

    @Synchronized
    override fun intercept(chain: Interceptor.Chain): Response {
        var request = chain.request()
        repeat(5) {
            if (chain.call().isCanceled()) throw IOException()
            val headers = JSONObject()
            for ((key, value) in request.headers) {
                if (key.lowercase() !in listOf("host", "content-length", "connection", "transfer-encoding", "accept-encoding")) {
                    headers.put(key, value)
                }
            }
            if (request.header("Cookie") == null) {
                cookiesFor(request.url)?.let { headers.put("Cookie", it) }
            }
            val message = JSONObject().put("url", request.url.toString()).put("method", request.method).put("headers", headers)
            request.body?.let {
                val buffer = Buffer()
                it.writeTo(buffer)
                if (buffer.size > 256 * 1024) throw IOException()
                val body = buffer.readByteArray()
                val text = body.toString(Charsets.UTF_8)
                if (!body.contentEquals(text.toByteArray())) throw IOException()
                message.put("body", text)
                it.contentType()?.let { type -> headers.put("Content-Type", type.toString()) }
            }
            output.sendJson(JSONObject().put("http", message))
            val reply = input.readJson(8 * 1024 * 1024)
            if (reply.has("error")) throw IOException()
            val fields = reply.getJSONObject("headers")
            val responseHeaders = Headers.Builder()
            for (key in fields.keys()) {
                val values = fields.optJSONArray(key) ?: JSONArray().put(fields.get(key))
                for (i in 0 until values.length()) responseHeaders.addUnsafeNonAscii(key, values.getString(i))
            }
            val received = responseHeaders.build()
            for (cookie in Cookie.parseAll(request.url, received)) {
                if (cookies.size >= 256) cookies.remove(cookies.keys.first())
                cookies[Triple(cookie.name, cookie.domain, cookie.path)] = cookie
            }
            val code = reply.getInt("statusCode")
            val next = received["Location"]?.let { request.url.resolve(it) }
            if (code !in listOf(301, 302, 303, 307, 308) || next == null) {
                val bytes = Base64.decode(reply.getString("data"), Base64.DEFAULT)
                return Response.Builder().request(request).code(code).protocol(Protocol.HTTP_1_1).message("")
                    .headers(received).body(bytes.toResponseBody(received["Content-Type"]?.toMediaTypeOrNull())).build()
            }
            val builder = request.newBuilder().url(next)
            if (next.host != request.url.host || next.port != request.url.port || next.scheme != request.url.scheme) {
                if (request.method != "GET" && request.method != "HEAD") throw IOException()
                builder.removeHeader("Authorization").removeHeader("Cookie")
            }
            if (code == 303 || (code in listOf(301, 302) && request.method == "POST")) {
                builder.get().removeHeader("Content-Type")
            }
            request = builder.build()
        }
        throw IOException()
    }
}
