package com.sidetool.moa.android.updates

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipFile

class UpdateFileProvider : FileProvider()

/** The exposed directory contains only the verified APK. The partial file stays outside it. */
internal class UpdatePackage(private val context: Context) {
    private val directory = File(context.cacheDir, "app-updates")
    private val packages = File(directory, "packages")
    private val part = File(directory, "incoming.part")
    private fun destination(release: Release) = File(packages, release.filename)
    private val filename = Regex("""MOA-Android-[0-9.]+(?:-beta\.[0-9]+)?-arm64\.apk""")

    fun exists(release: Release): Boolean = destination(release).let { it.isFile && it.length() == release.size }
    fun clean(keep: Release?) {
        part.delete()
        packages.listFiles()?.filter { it.isFile && it.name != keep?.filename && filename.matches(it.name) }
            ?.forEach { it.delete() }
    }

    fun download(source: GitHubReleases, job: Job, release: Release, progress: (Long) -> Unit) {
        if (!packages.isDirectory && !packages.mkdirs()) throw UpdateFailure("storage")
        if (directory.usableSpace < release.size + 16L * 1024 * 1024) throw UpdateFailure("storage")
        try {
            source.download(job, release, part, progress)
            job.ensureActive()
            verify(job, part, release)
            job.ensureActive()
            if (!part.renameTo(destination(release))) throw UpdateFailure("storage")
        } finally {
            part.delete()
        }
    }

    fun recheck(job: Job, release: Release) {
        val apk = destination(release)
        try {
            verify(job, apk, release)
        } catch (failure: UpdateFailure) {
            apk.delete()
            throw failure
        }
    }

    @Suppress("DEPRECATION")
    private fun verify(job: Job, apk: File, release: Release) {
        if (!apk.isFile || apk.length() != release.size) throw UpdateFailure("incomplete")
        val sha = MessageDigest.getInstance("SHA-256")
        apk.inputStream().use { input ->
            val buffer = ByteArray(128 * 1024)
            while (true) {
                job.ensureActive()
                val n = input.read(buffer)
                if (n < 0) break
                sha.update(buffer, 0, n)
            }
        }
        if ("sha256:" + sha.digest().joinToString("") { "%02x".format(it) } != release.digest)
            throw UpdateFailure("integrity")
        job.ensureActive()
        val pm = context.packageManager
        val flags = PackageManager.GET_SIGNING_CERTIFICATES
        val installed = pm.getPackageInfo(context.packageName, flags)
        val candidate = pm.getPackageArchiveInfo(apk.absolutePath, flags) ?: throw UpdateFailure("integrity")
        if (candidate.packageName != installed.packageName || candidate.versionName != release.versionName ||
            candidate.longVersionCode <= installed.longVersionCode ||
            (candidate.applicationInfo?.minSdkVersion ?: Int.MAX_VALUE) > Build.VERSION.SDK_INT)
            throw UpdateFailure("incompatible")
        // Only updates with exactly the installed signers may reach the system installer.
        fun signers(info: PackageInfo) = info.signingInfo?.apkContentsSigners?.toSet().orEmpty()
        val trusted = signers(installed)
        if (trusted.isEmpty() || signers(candidate) != trusted) throw UpdateFailure("integrity")
        val supported = ZipFile(apk).use { zip ->
            Build.SUPPORTED_ABIS.any { zip.getEntry("lib/$it/libmoa.so") != null }
        }
        if (!supported) throw UpdateFailure("incompatible")
    }

    fun installIntent(release: Release): Intent {
        val uri = FileProvider.getUriForFile(context, context.packageName + ".updates", destination(release))
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            clipData = ClipData.newRawUri("MOA Android", uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
