package com.sidetool.moa.android

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.lifecycleScope
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** All files come from a user selection. No storage permission or permanent grant. */
internal class DeviceFiles(
    private val activity: ComponentActivity,
    private val runtime: () -> DeviceRuntime?,
    private val dispatch: (String, JSONObject) -> Unit
) {
    private val resolver get() = activity.contentResolver
    private var callback: ValueCallback<Array<Uri>>? = null
    private var subtitle: ByteArray? = null
    private var importing = false
    private fun toast(text: String) = Toast.makeText(activity, text, Toast.LENGTH_LONG).show()

    private val chooser = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val target = callback
        callback = null
        val items = if (result.resultCode == android.app.Activity.RESULT_OK) result.data?.let { intent ->
            val clip = intent.clipData
            if (clip == null) listOfNotNull(intent.data) else List(minOf(clip.itemCount, 256)) { clip.getItemAt(it).uri }
        } else null
        target?.onReceiveValue(items?.filter { it?.scheme == ContentResolver.SCHEME_CONTENT }?.filterNotNull()
            ?.takeIf { it.isNotEmpty() }?.toTypedArray())
    }

    fun choose(target: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
        if (callback != null) { target.onReceiveValue(null); return true }
        callback = target
        val images = params.acceptTypes.isNotEmpty() && params.acceptTypes.all { it.startsWith("image/") }
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(if (images) "image/*" else "*/*")
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
        try { chooser.launch(intent) } catch (_: Exception) { cancel() }
        return true
    }
    fun cancel() { callback?.onReceiveValue(null); callback = null }

    private val export = activity.registerForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        val bytes = subtitle
        subtitle = null
        if (uri?.scheme == "content" && bytes != null) activity.lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching { checkNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(bytes) } }.isSuccess
            }
            toast(if (ok) "자막을 저장했어요." else "자막을 저장하지 못했어요.")
        }
    }
    fun exportSubtitle(message: JSONObject) {
        if (subtitle != null || message.optString("action") != "exportSubtitle") return
        val name = message.getString("filename").substringAfterLast('/').substringAfterLast('\\').takeLast(190)
        if (!Regex(""".+\.(?:srt|ass|ssa|vtt|smi|sami)""", RegexOption.IGNORE_CASE).matches(name)) return
        val bytes = message.getString("content").toByteArray()
        if (bytes.size > 4 * 1024 * 1024) return toast("자막은 4MB 이하로 저장할 수 있어요.")
        subtitle = bytes
        export.launch(name)
    }

    private val videos = activity.registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { items ->
        val server = runtime() ?: return@registerForActivityResult
        if (importing || items.isEmpty()) return@registerForActivityResult
        importing = true
        TransferService.setActive(activity, "import", true)
        toast("선택한 영상을 앱 저장공간에 복사하고 있어요.")
        activity.lifecycleScope.launch {
            try {
                val copied = withContext(Dispatchers.IO) {
                    items.distinct().count { uri -> runCatching { copyVideo(uri, server.mediaDir) }.isSuccess }
                }
                if (copied > 0) {
                    server.scan()
                    dispatch("moa:media-imported", JSONObject().put("count", copied))
                }
                toast(when (copied) {
                    0 -> "가져오지 못했어요. 파일 형식과 여유 공간을 확인해 주세요."
                    items.size -> "영상 ${copied}개를 가져왔어요."
                    else -> "영상 ${items.size}개 중 ${copied}개를 가져왔어요. 파일 형식과 여유 공간을 확인해 주세요."
                })
            } catch (error: Exception) {
                if (BuildConfig.DEBUG) android.util.Log.w("MoaBoot", "Scan request failed", error)
                toast("복사한 영상을 스캔하지 못했어요. 라이브러리에서 폴더를 확인해 주세요.")
            }
            finally { importing = false; TransferService.setActive(activity, "import", false) }
        }
    }
    fun importMedia() { if (!importing) videos.launch(arrayOf("video/*", "application/x-matroska")) }

    private var pending: MediaFolder? = null
    private val mediaTree = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri == null) return@registerForActivityResult dispatch("moa:media-folder", JSONObject())
        activity.lifecycleScope.launch {
            pending = withContext(Dispatchers.IO) { runCatching { MediaFolder.read(resolver, uri) }.getOrNull() }
            dispatch("moa:media-folder", pending?.preview()
                ?: JSONObject().put("error", "폴더에서 읽을 수 있는 영상을 찾지 못했어요. 폴더나 파일 수를 확인해 주세요."))
        }
    }
    fun pickMediaFolder() {
        if (importing) {
            dispatch("moa:media-folder", JSONObject().put("error", "현재 가져오기가 끝나면 다시 시도해 주세요."))
            return
        }
        pending = null
        mediaTree.launch(null)
    }
    fun importFolder(message: JSONObject) {
        val server = runtime() ?: return
        val folder = pending?.takeIf { it.token == message.optString("token") } ?: return
        val type = message.optString("type")
        if (importing || type !in setOf("movie", "anime", "series")) return
        val label = message.optString("label").trim().ifEmpty { folder.name }.take(200)
        pending = null
        importing = true
        TransferService.setActive(activity, "import", true)
        toast("선택한 폴더를 앱 저장공간에 복사하고 있어요.")
        activity.lifecycleScope.launch {
            try {
                val directory = withContext(Dispatchers.IO) { folder.copy(resolver, server.mediaDir.parentFile!!) }
                server.scan(directory, type, label)
                dispatch("moa:media-imported", JSONObject().put("count", folder.files.size))
                toast("파일 ${folder.files.size}개를 가져왔어요.")
            } catch (error: Exception) {
                if (BuildConfig.DEBUG) android.util.Log.w("MoaBoot", "Folder import failed", error)
                toast("폴더를 가져오지 못했어요. 저장공간과 파일 접근 권한을 확인해 주세요.")
            } finally {
                importing = false
                TransferService.setActive(activity, "import", false)
            }
        }
    }

    private suspend fun copyVideo(uri: Uri, root: File) {
        require(uri.scheme == "content")
        val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: error("Missing name")
        require(safeMediaName(name) &&
            name.substringAfterLast('.').lowercase() in setOf("mkv","mp4","m4v","webm","avi","mov","ts"))
        copyDocument(resolver, uri, availableName(File(root, name)))
    }

    private val plugins = activity.registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { tree ->
        if (tree == null) return@registerForActivityResult dispatch("moa:plugin-folder", JSONObject().put("files", JSONArray()))
        activity.lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) {
                runCatching { pluginFiles(tree) }.getOrElse { JSONObject().put("error", "플러그인 폴더의 파일과 크기를 확인해 주세요.") }
            }
            dispatch("moa:plugin-folder", result)
        }
    }
    fun pluginFolder() = plugins.launch(null)

    private fun pluginFiles(tree: Uri): JSONObject {
        require(tree.scheme == "content")
        val files = JSONArray()
        val columns = arrayOf("document_id", "_display_name", "mime_type")
        var entries = 0
        var total = 0
        fun walk(id: String, prefix: String, depth: Int) {
            require(depth <= 8)
            val list = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
            checkNotNull(resolver.query(list, columns, null, null, null)).use { rows ->
                while (rows.moveToNext()) {
                    require(++entries <= 256)
                    val child = rows.getString(0)
                    val name = rows.getString(1)
                    if (name == "__MACOSX" || name.startsWith("._")) continue
                    require(name != ".." && name != "." && '/' !in name && '\\' !in name)
                    if (rows.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) {
                        walk(child, "$prefix$name/", depth + 1)
                    } else if (name in listOf("manifest.json", "index.html", "plugin.js") || name.endsWith(".moa-plugin.json")) {
                        val uri = DocumentsContract.buildDocumentUriUsingTree(tree, child)
                        val bytes = checkNotNull(resolver.openInputStream(uri)).use { it.boundedFile() }
                        total += bytes.size
                        require(total <= 4 * 1024 * 1024)
                        files.put(JSONObject().put("name", prefix + name).put("content", bytes.decodeToString(throwOnInvalidSequence = true)))
                    }
                }
            }
        }
        walk(DocumentsContract.getTreeDocumentId(tree), "", 0)
        require(files.length() > 0)
        return JSONObject().put("files", files)
    }

    private fun InputStream.boundedFile(): ByteArray {
        val out = ByteArrayOutputStream()
        val buf = ByteArray(8192)
        while (true) {
            val size = read(buf)
            if (size < 0) return out.toByteArray()
            require(out.size() + size <= 256 * 1024)
            out.write(buf, 0, size)
        }
    }
}
