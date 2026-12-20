package com.sidetool.moa.android.updates

import android.content.Context
import android.os.SystemClock
import com.sidetool.moa.android.BuildConfig
import com.sidetool.moa.android.MainActivity
import com.sidetool.moa.android.TransferService
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.IOException
import java.lang.ref.WeakReference

/** One device, one channel and one transfer. The WebView can only select an offered tag. */
internal class AppUpdater(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val source = GitHubReleases()
    private val files = UpdatePackage(context)
    private val prefs = context.getSharedPreferences("app-updates", Context.MODE_PRIVATE)
    private val installed = requireNotNull(Version.parse("v" + BuildConfig.VERSION_NAME))
    private var channel = prefs.getString("channel", null)?.takeIf { it in channels } ?: installed.channel
    private var notices = prefs.getBoolean("notices", true)
    private var checkedAt = 0L
    private var lastAttempt = 0L
    private var feed: Feed? = restore()
    private val release: Release? get() = feed?.release
    private var phase = restingPhase()
    private var error: String? = null
    private var received = 0L
    private var owner = WeakReference<MainActivity>(null)
    private var operation: Job? = null
    private var timer: Job? = null
    private val initialCleanup = release.let { saved -> scope.launch(Dispatchers.IO) { files.clean(saved) } }

    private fun restore(): Feed? = runCatching {
        val saved = JSONObject(prefs.getString("feed", null) ?: return null)
        if (saved.getString("version") != BuildConfig.VERSION_NAME || saved.getString("channel") != channel) return null
        val offer = saved.optJSONObject("release")?.let(Release::cached)
        if (offer != null) {
            val version = Version.parse(offer.tag) ?: return null
            if (version.channel != channel || version <= installed) return null
        }
        val at = saved.getLong("at")
        if (at <= 0 || at > System.currentTimeMillis()) return null
        val result = Feed(saved.getBoolean("found"), offer, saved.optString("etag").takeIf { it.isNotEmpty() })
        checkedAt = at
        result
    }.getOrNull()

    private fun save(result: Feed) {
        val saved = JSONObject().put("version", BuildConfig.VERSION_NAME).put("channel", channel)
            .put("at", checkedAt).put("etag", result.etag).put("found", result.found)
            .put("release", result.release?.let { it.publicData().put("digest", it.digest) })
        prefs.edit().putString("feed", saved.toString()).apply()
    }

    private fun allowed() = runCatching { context.packageManager.canRequestPackageInstalls() }.getOrDefault(false)

    private fun restingPhase(): String {
        val offer = release
        return when {
            feed == null -> "idle"
            feed?.found == false -> "empty"
            offer == null -> "current"
            !files.exists(offer) -> "available"
            allowed() -> "downloaded"
            else -> "permission"
        }
    }

    private fun publish() {
        val offer = release
        val snoozed = offer != null && prefs.getString("closedTag", null) == offer.tag &&
            prefs.getLong("until", 0) > System.currentTimeMillis()
        owner.get()?.showAppUpdate(JSONObject().put("currentVersion", BuildConfig.VERSION_NAME)
            .put("channel", channel).put("notices", notices).put("snoozed", snoozed)
            .put("phase", phase).put("checkedAt", checkedAt.takeIf { it > 0 } ?: JSONObject.NULL)
            .put("release", offer?.publicData() ?: JSONObject.NULL)
            .put("received", received).put("total", offer?.size ?: 0).put("error", error ?: JSONObject.NULL))
    }

    fun command(activity: MainActivity, request: JSONObject) {
        owner = WeakReference(activity)
        val command = request.optString("command")
        val offer = release?.takeIf { it.tag == request.optString("tag") }
        when (command) {
            "status" -> schedule()
            "notices" -> (request.opt("enabled") as? Boolean)?.let {
                notices = it
                prefs.edit().putBoolean("notices", it).remove("closedTag").remove("until").apply()
                schedule()
            }
            "snooze" -> prefs.edit().putString("closedTag", release?.tag)
                .putLong("until", System.currentTimeMillis() + DAY).apply()
            "cancel" -> if (phase == "downloading") {
                operation?.cancel()
                source.cancel()
            }
            else -> if (operation == null) when (command) {
                "check" -> checkNow()
                "channel" -> request.optString("channel").takeIf { it in channels && it != channel }?.let {
                    channel = it
                    checkedAt = 0
                    feed = null
                    prefs.edit().putString("channel", it).remove("feed").apply()
                    checkNow()
                }
                "download" -> if (offer != null && phase in setOf("available", "failed")) transfer(offer, true)
                "install" -> if (offer != null && phase in setOf("permission", "downloaded", "failed")) {
                    when {
                        !files.exists(offer) -> { phase = "available"; error = null }
                        !allowed() -> {
                            phase = "permission"
                            error = null
                            if (!activity.allowAppUpdates(offer.tag)) fail("installer")
                        }
                        else -> transfer(offer, false)
                    }
                }
            }
        }
        // Also acknowledge obsolete or duplicate commands so no button stays locked.
        publish()
    }

    fun resumed(activity: MainActivity) {
        if (owner.get() !== activity) return
        if (operation == null && phase in setOf("permission", "downloaded")) phase = restingPhase()
        publish()
        schedule()
    }

    fun stopped(activity: MainActivity) {
        if (owner.get() === activity) timer?.cancel()
    }

    fun permissionResult(activity: MainActivity, tag: String) {
        owner = WeakReference(activity)
        val target = release
        if (target?.tag != tag || operation != null) return
        error = null
        phase = restingPhase()
        if (phase == "downloaded") transfer(target, false)
        publish()
    }

    // No background alarms or startup barrier. Only a visible app checks automatically.
    private fun schedule() {
        timer?.cancel()
        if (!notices || operation != null) return
        val now = System.currentTimeMillis()
        val due = maxOf(checkedAt + 6 * HOUR, lastAttempt + HOUR / 2)
        timer = scope.launch {
            delay((due - now).coerceIn(4_000L, 6 * HOUR))
            if (owner.get()?.canCheckAppUpdates() == true && notices && operation == null) checkNow()
        }
    }

    private fun checkNow() {
        lastAttempt = System.currentTimeMillis()
        run("checking") { job ->
            val result = withContext(Dispatchers.IO) {
                source.check(job, channel, installed, feed).also { files.clean(it.release) }
            }
            checkedAt = System.currentTimeMillis()
            feed = result
            save(result)
            phase = restingPhase()
        }
    }

    private fun transfer(offer: Release, download: Boolean) {
        run(if (download) "downloading" else "verifying") { job ->
            if (download) TransferService.setActive(context, "apk-update", true)
            try {
                withContext(Dispatchers.IO) {
                    if (download) {
                        files.clean(offer)
                        var last = 0L
                        files.download(source, job, offer) { bytes ->
                            val now = SystemClock.elapsedRealtime()
                            if (bytes == offer.size || now - last >= 175) {
                                last = now
                                scope.launch {
                                    if (operation === job && job.isActive) {
                                        received = bytes
                                        if (bytes == offer.size) phase = "verifying"
                                        publish()
                                    }
                                }
                            }
                        }
                    } else files.recheck(job, offer)
                }
                received = offer.size
                phase = restingPhase()
                if (phase == "downloaded") {
                    val activity = owner.get()
                    if (activity?.canInstallAppUpdate() == true &&
                        !runCatching { activity.startActivity(files.installIntent(offer)) }.isSuccess) fail("installer")
                }
            } finally {
                if (download) TransferService.setActive(context, "apk-update", false)
            }
        }
    }

    private fun run(initial: String, action: suspend (Job) -> Unit) {
        timer?.cancel()
        received = 0
        phase = initial
        error = null
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                publish()
                initialCleanup.join()
                action(currentCoroutineContext().job)
            } catch (e: Exception) {
                when {
                    !isActive || e is CancellationException -> { phase = restingPhase(); received = 0 }
                    e is UpdateFailure -> fail(e.reason)
                    e is IOException -> fail("network")
                    else -> fail("unavailable")
                }
            } finally {
                operation = null
                publish()
                schedule()
            }
        }
        operation = job
        job.start()
    }

    private fun fail(reason: String) {
        // A failed refresh must not replace a verified pending install with a download retry.
        // Keep the previous check time and surface the error in settings.
        if (phase == "checking" && release != null && reason != "invalid-release") {
            phase = restingPhase()
        } else {
            if (phase == "checking" && reason == "invalid-release") {
                feed = null
                prefs.edit().remove("feed").apply()
            }
            phase = "failed"
        }
        error = reason
    }

    private companion object {
        val channels = setOf("stable", "beta")
        const val HOUR = 3_600_000L
        const val DAY = 24 * HOUR
    }
}
