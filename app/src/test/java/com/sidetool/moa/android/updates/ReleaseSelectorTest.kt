package com.sidetool.moa.android.updates

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ReleaseSelectorTest {
    private fun version(tag: String) = requireNotNull(Version.parse(tag))

    private fun entry(tag: String, beta: Boolean = "-beta." in tag): JSONObject {
        val file = "MOA-Android-" + tag.drop(1) + "-arm64.apk"
        val asset = JSONObject().put("name", file).put("state", "uploaded").put("size", 1024)
            .put("browser_download_url", "https://github.com/sidetool/moa-android/releases/download/$tag/$file")
            .put("digest", "sha256:" + "a".repeat(64))
        return JSONObject().put("tag_name", tag).put("prerelease", beta).put("draft", false)
            .put("published_at", "2026-12-20T00:00:00Z").put("assets", JSONArray().put(asset))
    }

    @Test fun channelsChooseNewestNumericVersionAcrossPages() {
        val stable = ReleaseSelector("stable", version("v0.1.6"))
        val beta = ReleaseSelector("beta", version("v0.1.6"))
        for (s in listOf(stable, beta)) {
            s.accept(JSONArray().put(entry("v0.1.8-beta.2")).put(entry("v0.1.7"))
                .put(entry("v0.1.22").put("draft", true)).put(entry("v0.1.21", true)))
            s.accept(JSONArray().put(entry("v0.1.8-beta.10")).put(entry("v0.1.10"))
                .put(entry("v1.2.3-beta.1", false)).put(entry("v1.2.3-rc.9")))
        }
        assertEquals("v0.1.10", stable.update()?.tag)
        assertEquals("v0.1.8-beta.10", beta.update()?.tag)
    }

    @Test fun channelSwitchNeverDowngradesAndSameNumberFinalIsNewer() {
        val s = ReleaseSelector("stable", version("v0.1.7-beta.2"))
        assertFalse(s.found)
        s.accept(JSONArray().put(entry("v0.1.6")))
        assertTrue(s.found)
        assertNull(s.update())
        s.accept(JSONArray().put(entry("v0.1.7")))
        assertEquals("v0.1.7", s.update()?.tag)
        val b = ReleaseSelector("beta", version("v0.1.7"))
        b.accept(JSONArray().put(entry("v0.1.7-beta.5")).put(entry("v0.1.8")))
        assertNull(b.update())
        for (tag in listOf("v1.4", "v1.2.3-beta.0", "v01.2.3", "1.2.3", "v1.2.3+test", "v1.2.3/"))
            assertNull(Version.parse(tag))
    }

    @Test fun rejectMissingOrAmbiguousAssetsAndUnexpectedOrigins() {
        for ((field, value) in listOf("digest" to "", "size" to 0, "size" to MAX_APK_BYTES + 1,
                "name" to "app-debug.apk", "state" to "open",
                "browser_download_url" to "https://example.invalid/other.apk", "duplicate" to true)) {
            val bad = entry("v0.2.0")
            val assets = bad.getJSONArray("assets")
            val first = assets.getJSONObject(0)
            if (field == "duplicate") assets.put(first) else first.put(field, value)
            val s = ReleaseSelector("stable", version("v0.1.6"))
            s.accept(JSONArray().put(entry("v0.1.7")).put(bad))
            assertEquals("invalid-release", assertThrows(UpdateFailure::class.java) { s.update() }.reason)
        }
    }

    @Test fun onlyDisplayFieldsAreSharedWithWebView() {
        val s = ReleaseSelector("stable", version("v0.1.6"))
        s.accept(JSONArray().put(entry("v0.1.7").put("body", "notes\u202E" + "a".repeat(60_100))))
        val offer = requireNotNull(s.update())
        assertTrue(offer.body.length <= 60_000)
        assertFalse(offer.body.contains('\u202E'))
        val publicData = offer.publicData()
        assertEquals(setOf("tag", "name", "body", "publishedAt", "size"), publicData.keys().asSequence().toSet())
        assertEquals(offer, Release.cached(publicData.put("digest", offer.digest)))
    }
}
