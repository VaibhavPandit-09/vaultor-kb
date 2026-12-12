package com.vaultor.next.nativebridge

import org.json.JSONObject

object VaultorRust {
    init {
        System.loadLibrary("vaultor_android")
    }

    external fun nativeOpenWorkspace(rootPath: String): String
    external fun nativeCloseWorkspace(handle: Long)
    external fun nativeWorkspaceRequest(handle: Long, requestJson: String): String

    external fun nativeWritingCheck(inputJson: String): String
    external fun nativeWritingRules(mode: String, dialect: String): String
    external fun nativeWritingShutdown()

    external fun nativeHostStart(accessDir: String, workspaceRoot: String, address: String): String
    external fun nativeHostOwnerCommand(handle: Long, command: String): String
    external fun nativeHostStop(handle: Long)

    fun unwrapOk(raw: String): JSONObject {
        val obj = JSONObject(raw)
        if (obj.has("error")) {
            error(obj.getString("error"))
        }
        return obj
    }
}
