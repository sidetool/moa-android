package com.sidetool.moa.android.updates

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

internal const val REPOSITORY = "sidetool/moa-android"
internal const val MAX_APK_BYTES = 512L * 1024 * 1024

internal class UpdateFailure(val reason: String) : Exception(reason)
internal fun invalidRelease(): Nothing = throw UpdateFailure("invalid-release")

/** Only the two tag forms used by MOA. A final release sorts after all its betas. */
internal data class Version(
    val major: Int, val minor: Int, val patch: Int, val beta: Int?
) : Comparable<Version> {
    val channel: String get() = if (beta == null) "stable" else "beta"
    override fun compareTo(other: Version): Int = compareValuesBy(this, other,
        { it.major }, { it.minor }, { it.patch }, { it.beta ?: Int.MAX_VALUE })

    companion object {
        private val pattern = Regex("""v(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-beta\.([1-9]\d{0,7}))?""")
        fun parse(tag: String): Version? {
            val parts = pattern.matchEntire(tag)?.groupValues ?: return null
            return Version(parts[1].toInt(), parts[2].toInt(), parts[3].toInt(), parts[4].toIntOrNull())
        }
    }
}

private val sha256 = Regex("sha256:[0-9a-f]{64}")
private val controls = Regex("""[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]""")
private fun JSONObject.text(key: String, limit: Int): String =
    (opt(key) as? String).orEmpty().take(limit).replace(controls, "").trimEnd { it.isHighSurrogate() }

internal data class Release(
    val tag: String, val name: String, val body: String, val publishedAt: String,
    val size: Long, val digest: String
) {
    val versionName get() = tag.removePrefix("v")
    val filename get() = "MOA-Android-$versionName-arm64.apk"
    val url get() = "https://github.com/$REPOSITORY/releases/download/$tag/$filename"

    init {
        if (Version.parse(tag) == null || size !in 1..MAX_APK_BYTES || !sha256.matches(digest)) invalidRelease()
    }

    fun publicData(): JSONObject = JSONObject().put("tag", tag).put("name", name)
        .put("body", body).put("publishedAt", publishedAt).put("size", size)

    companion object {
        fun cached(json: JSONObject) = Release(json.getString("tag"), json.text("name", 200),
            json.text("body", 60_000), json.getString("publishedAt"), json.getLong("size"), json.getString("digest"))
    }
}

/** Select by numeric version, independent of publish date, release order or the Latest badge. */
internal class ReleaseSelector(private val channel: String, private val installed: Version) {
    private var best: Version? = null
    private var item: JSONObject? = null
    val found get() = best != null

    fun accept(page: JSONArray) {
        for (i in 0 until page.length()) {
            val candidate = page.optJSONObject(i) ?: invalidRelease()
            if (candidate.opt("draft") != false) continue
            val version = Version.parse(candidate.optString("tag_name")) ?: continue
            if (version.channel != channel || candidate.opt("prerelease") != (version.beta != null)) continue
            if (best?.let { it >= version } == true) continue
            best = version
            item = candidate
        }
    }

    fun update(): Release? {
        val entry = item ?: return null
        if (requireNotNull(best) <= installed) return null
        val tag = entry.getString("tag_name")
        val publishedAt = entry.text("published_at", 40)
        if (runCatching { Instant.parse(publishedAt) }.isFailure) invalidRelease()
        val filename = "MOA-Android-" + tag.drop(1) + "-arm64.apk"
        val files = entry.optJSONArray("assets") ?: invalidRelease()
        val apk = (0 until files.length()).mapNotNull { files.optJSONObject(it) }
            .singleOrNull { it.optString("name") == filename } ?: invalidRelease()
        if (apk.optString("state") != "uploaded") invalidRelease()
        val release = Release(tag, entry.text("name", 200), entry.text("body", 60_000),
            publishedAt, apk.optLong("size"), apk.optString("digest"))
        // No feed- or renderer-supplied download URL ever reaches the HTTP client.
        if (apk.optString("browser_download_url") != release.url) invalidRelease()
        return release
    }
}
