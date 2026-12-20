package com.sidetool.moa.android

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import java.io.File
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONObject

private val videoTypes = setOf("mkv", "mp4", "m4v", "webm", "avi", "mov", "ts")
private val subtitleTypes = setOf("srt", "vtt", "smi", "sami", "ass", "ssa")
private val artworkName = Regex("""(poster|folder|fanart)\.(jpg|jpeg|png|webp)""", RegexOption.IGNORE_CASE)
private const val MAX_NFO = 2L * 1024 * 1024 - 1
private const val MAX_ARTWORK = 16L * 1024 * 1024
private const val SPACE_RESERVE = 64L * 1024 * 1024

internal fun safeMediaName(name: String) = name.isNotBlank() && name != "." && name != ".." &&
    name.none { it == '/' || it == '\\' || it.isISOControl() } && name.toByteArray().size <= 240

/** Use a new name for a conflicting import. Never replace copies already selected for playback. */
internal fun availableName(dest: File, folder: Boolean = false): File {
    if (!dest.exists()) return dest
    val base = if (folder) dest.name else dest.nameWithoutExtension
    val extension = if (folder) "" else "." + dest.extension
    return (1..10000).asSequence().map { File(dest.parentFile, "$base ($it)$extension") }.first { !it.exists() }
}

internal suspend fun copyDocument(
    resolver: ContentResolver, uri: Uri, dest: File, expected: Long? = null, maxBytes: Long? = null,
) {
    val parent = checkNotNull(dest.parentFile)
    parent.mkdirs()
    val tmp = File.createTempFile("import-", ".part", parent)
    try {
        var total = 0L
        val buffer = ByteArray(256 * 1024)
        checkNotNull(resolver.openInputStream(uri)).use { input ->
            tmp.outputStream().use { output ->
                var nextCheck = 0L
                while (true) {
                    currentCoroutineContext().ensureActive()
                    if (total >= nextCheck) {
                        check(parent.usableSpace > SPACE_RESERVE)
                        nextCheck = total + 8L * 1024 * 1024
                    }
                    val count = input.read(buffer)
                    if (count < 0) break
                    // A provider can return more bytes than it advertised during preview.
                    val limit = expected ?: maxBytes
                    check(limit == null || count <= limit - total)
                    output.write(buffer, 0, count)
                    total += count
                }
            }
        }
        check(total > 0 && (expected == null || expected == total))
        check(!dest.exists() && tmp.renameTo(dest))
    } finally { tmp.delete() }
}

/** A short-lived selection. The WebView sees a token and totals only.
 * A folder becomes visible to the library after every file has been copied. */
internal class MediaFolder private constructor(val name: String, val files: List<Entry>) {
    data class Entry(val uri: Uri, val relative: String, val size: Long?, val metadataLimit: Long?)
    val token = randomKey()
    private val bytes = if (files.any { it.size == null }) null else files.fold(0L) { sum, f -> Math.addExact(sum, f.size!!) }

    fun preview(): JSONObject = JSONObject().put("name", name).put("token", token)
        .put("count", files.size).put("bytes", bytes ?: JSONObject.NULL)
        .put("metadataCount", files.count { it.metadataLimit != null })

    suspend fun copy(resolver: ContentResolver, media: File): String {
        if (bytes != null) check(bytes <= media.usableSpace - SPACE_RESERVE)
        val stage = File(media.parentFile, "folder-$token.part")
        check(stage.mkdir())
        try {
            val base = stage.canonicalPath + File.separator
            for (entry in files) {
                val dest = File(stage, entry.relative)
                require(dest.canonicalPath.startsWith(base))
                copyDocument(resolver, entry.uri, dest, entry.size, entry.metadataLimit)
            }
            val target = availableName(File(media, name), folder = true)
            check(stage.renameTo(target))
            return target.name
        } finally { if (stage.exists()) stage.deleteRecursively() }
    }

    companion object {
        suspend fun read(resolver: ContentResolver, tree: Uri): MediaFolder {
            require(tree.scheme == ContentResolver.SCHEME_CONTENT)
            val root = DocumentsContract.getTreeDocumentId(tree)
            val rootUri = DocumentsContract.buildDocumentUriUsingTree(tree, root)
            val name = resolver.query(rootUri, arrayOf("_display_name"), null, null, null)
                ?.use { if (it.moveToFirst()) it.getString(0) else null }
                ?.takeIf { safeMediaName(it) } ?: "가져온 폴더"
            val files = mutableListOf<Entry>()
            val visited = mutableSetOf<String>()
            val columns = arrayOf("document_id", "_display_name", "mime_type", "_size")
            var count = 0
            var videos = 0
            suspend fun walk(id: String, prefix: String, depth: Int) {
                require(depth <= 24 && prefix.toByteArray().size < 3300)
                if (!visited.add(id)) return
                val list = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
                val children = mutableListOf<Pair<String, String>>()
                val stems = mutableSetOf<String>()
                val metadata = mutableListOf<Entry>()
                checkNotNull(resolver.query(list, columns, null, null, null)).use { rows ->
                    while (rows.moveToNext()) {
                        currentCoroutineContext().ensureActive()
                        require(++count <= 10000)
                        val child = rows.getString(0) ?: continue
                        val file = rows.getString(1) ?: continue
                        if (!safeMediaName(file) || file.startsWith('.')) continue
                        if (rows.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
                            children += child to "$prefix$file/"
                            continue
                        }
                        val ext = file.substringAfterLast('.', "").lowercase()
                        val size = if (rows.isNull(3)) null else rows.getLong(3).takeIf { it >= 0 }
                        if (size == 0L) continue
                        val limit = when {
                            ext == "nfo" -> MAX_NFO
                            artworkName.matches(file) -> MAX_ARTWORK
                            ext in videoTypes || ext in subtitleTypes -> null
                            else -> continue
                        }
                        // Providers may not know the size until the document is streamed.
                        if (limit != null && size != null && size > limit) continue
                        val entry = Entry(DocumentsContract.buildDocumentUriUsingTree(tree, child), prefix + file, size, limit)
                        if (ext in videoTypes) {
                            videos++
                            stems += file.substringBeforeLast('.').lowercase()
                        }
                        if (limit != null) metadata += entry else files += entry
                    }
                }
                // Resolve after the whole directory is known. Providers can list artwork first.
                if (stems.isNotEmpty()) metadata.filterTo(files) { entry ->
                    val filename = entry.relative.substringAfterLast('/').lowercase()
                    !filename.endsWith(".nfo") || filename == "movie.nfo" || filename == "tvshow.nfo" ||
                        filename.removeSuffix(".nfo") in stems
                }
                for ((key, sub) in children) walk(key, sub, depth + 1)
            }
            walk(root, "", 0)
            check(videos > 0)
            return MediaFolder(name, files)
        }
    }
}
