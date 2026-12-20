package com.sidetool.moa.android.cast

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import com.google.android.gms.cast.HlsSegmentFormat
import com.google.android.gms.cast.HlsVideoSegmentFormat
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaTrack
import java.net.Inet4Address
import java.net.InetAddress
import java.nio.ByteBuffer
import org.json.JSONObject

/** Both endpoints come from Android, never from the WebView or a source extension. */
internal data class CastLink(val network: Network, val host: String, val receiver: String) {
    companion object {
        fun current(manager: ConnectivityManager, peer: InetAddress?): CastLink? {
            if (peer !is Inet4Address || !(peer.isSiteLocalAddress || peer.isLinkLocalAddress)) return null
            val network = manager.activeNetwork ?: return null
            val caps = manager.getNetworkCapabilities(network) ?: return null
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
                !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) return null
            val props = manager.getLinkProperties(network) ?: return null
            val receiver = ByteBuffer.wrap(peer.address).int
            val from = props.linkAddresses.firstOrNull {
                val ip = it.address
                ip is Inet4Address && ip != peer && (ip.isSiteLocalAddress || ip.isLinkLocalAddress) &&
                    it.prefixLength in 1..32 &&
                    ((ByteBuffer.wrap(ip.address).int xor receiver) ushr (32 - it.prefixLength)) == 0
            } ?: return null
            return CastLink(network, from.address.hostAddress ?: return null, peer.hostAddress ?: return null)
        }
    }

    /** Reject any accidental direct, off-device, or unscoped media URL before SDK handoff. */
    fun load(data: JSONObject, token: String, title: String, position: Double): MediaLoadRequestData {
        val url = data.getString("url")
        val uri = Uri.parse(url)
        val path = "/cast/$token/"
        require(uri.scheme == "http" && uri.port in 1024..65535 && uri.encodedAuthority == host + ":" + uri.port)
        val base = "http://" + uri.encodedAuthority + path
        require(url.startsWith(base) && Regex("original|index[.]m3u8|remote/[A-Za-z0-9_-]{32}").matches(url.removePrefix(base)))
        val live = data.getBoolean("live")
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_GENERIC).apply {
            putString(MediaMetadata.KEY_TITLE, title.take(200).ifBlank { "MOA" })
        }
        val info = MediaInfo.Builder(url)
            .setStreamType(if (live) MediaInfo.STREAM_TYPE_LIVE else MediaInfo.STREAM_TYPE_BUFFERED)
            .setContentType(data.getString("mime"))
            .setMetadata(metadata)
        val duration = data.optDouble("duration", 0.0)
        if (!live && duration.isFinite() && duration > 0) info.setStreamDuration((duration * 1000).toLong())
        if (data.optString("hlsSegmentFormat") == "fmp4") {
            info.setHlsSegmentFormat(HlsSegmentFormat.FMP4)
                .setHlsVideoSegmentFormat(HlsVideoSegmentFormat.FMP4)
        }
        val request = MediaLoadRequestData.Builder().setAutoplay(true)
        if (!live) request.setCurrentTime((1000 * position).toLong())
        data.optJSONObject("subtitle")?.let { sub ->
            val captions = sub.getString("url")
            require(captions == base + "captions.vtt")
            val track = MediaTrack.Builder(1L, MediaTrack.TYPE_TEXT)
                .setContentId(captions).setContentType("text/vtt")
                .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                .setName(sub.optString("label").ifBlank { "자막" })
                .setLanguage(sub.optString("lang").ifBlank { "ko" })
                .build()
            info.setMediaTracks(listOf(track))
            request.setActiveTrackIds(longArrayOf(1L))
        }
        return request.setMediaInfo(info.build()).build()
    }
}
