package com.vaultor.next.storage

import org.json.JSONArray
import org.json.JSONObject

/** Validate the whole collection forest before creating a restore destination. */
internal fun parentFirstCollections(rows: JSONArray): List<JSONObject> {
    val ids = mutableSetOf<String>()
    val children = mutableMapOf<String?, MutableList<JSONObject>>()
    for (index in 0 until rows.length()) {
        val row = rows.getJSONObject(index)
        val id = row.opt("id") as? String
        require(!id.isNullOrBlank() && ids.add(id)) { "Invalid or duplicate collection in backup." }
        val parent = if (row.isNull("parentId")) null else row.opt("parentId") as? String
            ?: error("Invalid parent collection in backup.")
        children.getOrPut(parent) { mutableListOf() }.add(row)
    }
    val ordered = mutableListOf<JSONObject>()
    ordered.addAll(children[null].orEmpty())
    var next = 0
    while (next < ordered.size) {
        ordered.addAll(children[ordered[next++].getString("id")].orEmpty())
    }
    require(ordered.size == rows.length()) { "Backup contains a missing parent or a collection cycle." }
    return ordered
}
