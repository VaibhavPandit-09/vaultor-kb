package com.vaultor.next.editor

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

data class EditorSelectionState(
    val empty: Boolean = true,
    val activeBlockPath: String = "0",
    val canColor: Boolean = false,
    val slashQuery: String? = null,
    val composing: Boolean = false,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val underline: Boolean = false,
    val strike: Boolean = false,
    val code: Boolean = false,
    val heading: Int = 0,
    val bulletList: Boolean = false,
    val orderedList: Boolean = false,
    val taskList: Boolean = false,
    val blockquote: Boolean = false,
    val codeBlock: Boolean = false,
    val inTable: Boolean = false,
    val highlight: String? = null,
    val textColor: String? = null,
)

interface EditorBridgeListener {
    fun onReady()
    fun onLoaded(noteId: String, valid: Boolean)
    fun onContentChanged(noteId: String, content: JSONObject)
    fun onSelectionChanged(state: EditorSelectionState)
    fun onContentError(noteId: String)
    fun onOpenResourceLink(resourceId: String, title: String)
    fun onOpenImagePreview(resourceId: String, caption: String) {}
    fun onLintClicked(lintId: String, contextHash: String) {}
    fun onCompositionChanged(active: Boolean) {}
}

/**
 * Lazy single-instance WebView pool.
 * Allocates zero WebViews at app launch, instantiates on first note open with theme-matched
 * canvas backdrop (preventing OLED/Dark white flash), and reuses the warmed Tiptap DOM.
 */
class EditorWebViewPool(private val context: Context) {
    private var webView: WebView? = null
    private var lastBackgroundColor: Int = android.graphics.Color.BLACK

    @Volatile
    var isReady: Boolean = false
        private set

    @Volatile
    var listener: EditorBridgeListener? = null

    @Volatile
    var mediaLoader: ((resourceId: String) -> Pair<ByteArray, String>?)? = null

    fun setBackdropColor(colorArgb: Int) {
        lastBackgroundColor = colorArgb
        webView?.setBackgroundColor(colorArgb)
    }

    fun acquire(backdropColorArgb: Int = lastBackgroundColor): WebView {
        lastBackgroundColor = backdropColorArgb
        val existing = webView
        if (existing != null) {
            existing.setBackgroundColor(backdropColorArgb)
            (existing.parent as? ViewGroup)?.removeView(existing)
            return existing
        }
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context))
            .addPathHandler("/media/") { path ->
                val cleanId = path.trimStart('/').substringBefore('/')
                val loaded = runCatching { mediaLoader?.invoke(cleanId) }.getOrNull() ?: return@addPathHandler null
                WebResourceResponse(loaded.second, null, loaded.first.inputStream())
            }
            .build()
        val created = WebView(context.applicationContext).apply {
            setBackgroundColor(backdropColorArgb)
            @SuppressLint("SetJavaScriptEnabled")
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                    view: WebView?,
                    request: WebResourceRequest,
                ): WebResourceResponse? {
                    if (request.url.host == "appassets.androidplatform.net") {
                        return loader.shouldInterceptRequest(request.url)
                    }
                    return WebResourceResponse("text/plain", "utf-8", null)
                }

                override fun shouldOverrideUrlLoading(
                    view: WebView?,
                    request: WebResourceRequest,
                ): Boolean = true
            }
            addJavascriptInterface(object {
                @JavascriptInterface
                fun postMessage(raw: String) {
                    val msg = runCatching { JSONObject(raw) }.getOrNull() ?: return
                    post {
                        if (msg.optString("type") == "ready") isReady = true
                        val cb = listener ?: return@post
                        when (msg.optString("type")) {
                            "ready" -> {
                                cb.onReady()
                            }
                            "loaded" -> cb.onLoaded(msg.optString("noteId"), msg.optBoolean("valid", true))
                            "changed" -> {
                                val doc = msg.optJSONObject("content") ?: return@post
                                cb.onContentChanged(msg.optString("noteId"), doc)
                            }
                            "selection" -> {
                                val blocks = msg.optJSONObject("blocks")
                                val marks = msg.optJSONObject("marks")
                                val slash = if (msg.isNull("slashQuery")) null else msg.optString("slashQuery")
                                cb.onSelectionChanged(
                                    EditorSelectionState(
                                        empty = msg.optBoolean("empty", true),
                                        activeBlockPath = msg.optString("activeBlockPath", "0"),
                                        canColor = msg.optBoolean("canColor", false),
                                        slashQuery = slash,
                                        composing = msg.optBoolean("composing", false),
                                        bold = marks?.optBoolean("bold", false) == true,
                                        italic = marks?.optBoolean("italic", false) == true,
                                        underline = marks?.optBoolean("underline", false) == true,
                                        strike = marks?.optBoolean("strike", false) == true,
                                        code = marks?.optBoolean("code", false) == true,
                                        heading = blocks?.optInt("heading", 0) ?: 0,
                                        bulletList = blocks?.optBoolean("bulletList", false) == true,
                                        orderedList = blocks?.optBoolean("orderedList", false) == true,
                                        taskList = blocks?.optBoolean("taskList", false) == true,
                                        blockquote = blocks?.optBoolean("blockquote", false) == true,
                                        codeBlock = blocks?.optBoolean("codeBlock", false) == true,
                                        inTable = blocks?.optBoolean("inTable", false) == true,
                                        highlight = if (marks?.isNull("highlight") == true) null else marks?.optString("highlight"),
                                        textColor = if (marks?.isNull("textColor") == true) null else marks?.optString("textColor"),
                                    ),
                                )
                            }
                            "contentError" -> cb.onContentError(msg.optString("noteId"))
                            "openResourceLink" -> cb.onOpenResourceLink(
                                msg.optString("resourceId"),
                                msg.optString("title", "Note"),
                            )
                            "openImage" -> cb.onOpenImagePreview(
                                msg.optString("resourceId"),
                                msg.optString("caption", "Image"),
                            )
                            "lintClicked" -> cb.onLintClicked(
                                msg.optString("lintId"),
                                msg.optString("contextHash"),
                            )
                            "composition" -> cb.onCompositionChanged(msg.optBoolean("active", false))
                        }
                    }
                }
            }, "VaultorEditorHost")
            loadUrl("https://appassets.androidplatform.net/assets/editor.html")
        }
        webView = created
        return created
    }

    fun releaseIfNotAttached() {
        val current = webView ?: return
        if (current.parent == null) {
            isReady = false
            current.destroy()
            webView = null
        }
    }

    fun destroy() {
        listener = null
        isReady = false
        webView?.let { wv ->
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        }
        webView = null
    }
}
