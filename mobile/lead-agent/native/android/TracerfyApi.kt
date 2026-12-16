package com.aibhive.leadagent

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * Tracerfy skip-trace client.
 *
 * Live docs (Dec 2026): base https://tracerfy.com, auth `Authorization: Bearer <token>`,
 * batch `POST /v1/api/trace/` (multipart, trailing slash — without it the host returns 301 HTML).
 * There is no `/v1/api/health/` (production 404 HTML, mock JSON 404). Key checks use
 * `GET /v1/api/analytics/`, which does not spend credits.
 *
 * Batch pricing is per hit (normal 1, advanced 2). Rows with no match are omitted from
 * `GET /v1/api/queue/{id}` and are flagged here as misses (`billed: false`). This client
 * does not send `full_dataset=true` (that raises a hit to 5 credits).
 */
object TracerfyApi {
  const val BASE = "https://tracerfy.com"
  const val MAX_BATCH = 100

  private const val STATUS_PATH = "/v1/api/analytics/"
  private const val TRACE_PATH = "/v1/api/trace/"
  private const val USER_AGENT = "AiBhiveLeadAgent/1.0"

  data class HttpResult(
    val code: Int,
    val contentType: String,
    val location: String,
    val body: String,
  )

  fun normalizeKey(raw: String?): String {
    var key = raw?.trim().orEmpty()
    if (key.startsWith("Bearer ", ignoreCase = true)) key = key.substring(7).trim()
    return key
  }

  fun ping(context: Context): JSONObject {
    val key = LeadAgentStore.tracerfyKey(context)
    val endpoint = BASE + STATUS_PATH
    if (key.isBlank()) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "auth")
        .put("http", 0)
        .put("endpoint", endpoint)
        .put("message", "No Tracerfy API key is saved on this device.")
    }
    return try {
      val res = request(key, "GET", endpoint, null)
      classifyStatus(endpoint, res)
    } catch (e: Exception) {
      JSONObject()
        .put("ok", false)
        .put("kind", "network")
        .put("http", 0)
        .put("endpoint", endpoint)
        .put("message", "Network error reaching Tracerfy: " + (e.message ?: e.javaClass.simpleName))
    }
  }

  fun runBatch(context: Context, recordsJson: String): JSONObject {
    val key = LeadAgentStore.tracerfyKey(context)
    if (key.isBlank()) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "auth")
        .put("message", "No Tracerfy API key is saved on this device.")
    }
    val incoming = try {
      val text = recordsJson.trim()
      when {
        text.startsWith("[") -> JSONArray(text)
        text.startsWith("{") -> JSONObject(text).optJSONArray("records") ?: JSONArray()
        else -> JSONArray()
      }
    } catch (e: Exception) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "bad_json")
        .put("message", "Skip-trace list was not valid JSON.")
    }
    val rows = JSONArray()
    var skipped = 0
    for (i in 0 until incoming.length()) {
      val raw = incoming.optJSONObject(i)
      if (raw == null) {
        skipped++
        continue
      }
      val row = normalizeRecord(raw)
      if (row == null) skipped++ else rows.put(row)
    }
    if (rows.length() == 0) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "bad_rows")
        .put("skipped", skipped)
        .put("message", "No rows had an address, city, and state Tracerfy can trace.")
    }
    val named = (0 until rows.length()).all { i ->
      val row = rows.getJSONObject(i)
      row.optString("first_name").isNotBlank() && row.optString("last_name").isNotBlank()
    }
    val traceType = if (named) "normal" else "advanced"
    if (traceType == "normal") fillMailFromProperty(rows)
    val chunks = chunk(rows, MAX_BATCH)
    val queues = JSONArray()
    val errors = JSONArray()
    for (c in chunks.indices) {
      val slice = chunks[c]
      val start = c * MAX_BATCH
      onProgress?.invoke(c + 1, chunks.size, slice.length(), "submitting")
      val posted = try {
        postTrace(key, slice, traceType)
      } catch (e: Exception) {
        errors.put((e.message ?: "network error").take(300))
        onProgress?.invoke(c + 1, chunks.size, slice.length(), "failed")
        break
      }
      if (posted.optBoolean("mismatch") || posted.optInt("http") !in 200..299) {
        errors.put(posted.optString("message").ifBlank { "HTTP ${posted.optInt("http")}" })
        onProgress?.invoke(c + 1, chunks.size, slice.length(), "failed")
        break
      }
      val queueId = posted.optInt("queue_id")
      queues.put(
        JSONObject()
          .put("id", queueId)
          .put("rows", slice.length())
          .put("start", start)
          .put("http", posted.optInt("http")),
      )
      onProgress?.invoke(c + 1, chunks.size, slice.length(), "submitted")
    }
    val batch = JSONObject()
      .put("traceType", traceType)
      .put("chunkSize", MAX_BATCH)
      .put("queues", queues)
      .put("rows", rows)
    LeadAgentStore.writeText(LeadAgentStore.tracerfyBatchFile(context), batch.toString())
    val ok = errors.length() == 0 && queues.length() == chunks.size
    return JSONObject()
      .put("ok", ok)
      .put("kind", if (ok) "queued" else "partial")
      .put("traceType", traceType)
      .put("records", rows.length())
      .put("skipped", skipped)
      .put("chunks", chunks.size)
      .put("chunkSize", MAX_BATCH)
      .put("submittedChunks", queues.length())
      .put("queues", queues)
      .put("errors", errors)
      .put(
        "message",
        if (ok) {
          "Queued ${rows.length()} rows in ${queues.length()} batch(es) of up to $MAX_BATCH ($traceType trace, misses are not billed)."
        } else {
          "Stopped after ${queues.length()} of ${chunks.size} batches. ${errors.optString(0)}"
        },
      )
  }

  /** Optional hook so the native module can emit per-chunk progress. Cleared by the caller. */
  var onProgress: ((chunk: Int, chunks: Int, rows: Int, status: String) -> Unit)? = null

  fun getResults(context: Context, queueIdsJson: String?): JSONObject {
    val key = LeadAgentStore.tracerfyKey(context)
    if (key.isBlank()) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "auth")
        .put("message", "No Tracerfy API key is saved on this device.")
    }
    val batch = readBatch(context)
    val queues = selectQueues(batch, queueIdsJson)
    if (queues.length() == 0) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "no_batch")
        .put("message", "No skip-trace batch to read yet.")
    }
    val submitted = batch?.optJSONArray("rows") ?: JSONArray()
    val merged = JSONArray()
    var pending = false
    var pendingMessage = ""
    for (i in 0 until queues.length()) {
      val meta = queues.optJSONObject(i) ?: continue
      val id = meta.optInt("id")
      val start = meta.optInt("start")
      val count = meta.optInt("rows")
      val slice = sliceRows(submitted, start, count)
      val fetched = try {
        request(key, "GET", BASE + "/v1/api/queue/$id", null)
      } catch (e: Exception) {
        return JSONObject()
          .put("ok", false)
          .put("kind", "network")
          .put("message", "Network error reading queue $id: " + (e.message ?: "failed"))
      }
      val classified = classifyQueue(BASE + "/v1/api/queue/$id", fetched)
      if (classified.optBoolean("mismatch")) {
        return classified.put("ok", false)
      }
      if (classified.optString("kind") == "auth" || classified.optString("kind") == "forbidden") {
        return classified.put("ok", false)
      }
      if (classified.optInt("http") !in 200..299) {
        return JSONObject()
          .put("ok", false)
          .put("kind", "unexpected_status")
          .put("http", classified.optInt("http"))
          .put("message", classified.optString("message"))
      }
      val hits = classified.optJSONArray("hits") ?: JSONArray()
      if (hits.length() == 0 && queuePending(key, id)) {
        pending = true
        pendingMessage = "Queue $id is still processing."
        continue
      }
      mergeSlice(merged, slice, hits, id)
    }
    if (pending) {
      return JSONObject()
        .put("ok", true)
        .put("pending", true)
        .put("kind", "pending")
        .put("hits", 0)
        .put("misses", 0)
        .put("rows", JSONArray())
        .put("message", pendingMessage.ifBlank { "Tracerfy is still processing this batch." })
    }
    var hitCount = 0
    var missCount = 0
    for (i in 0 until merged.length()) {
      val row = merged.optJSONObject(i) ?: continue
      if (row.optBoolean("miss")) missCount++ else hitCount++
    }
    return JSONObject()
      .put("ok", true)
      .put("pending", false)
      .put("kind", "ready")
      .put("traceType", batch?.optString("traceType").orEmpty())
      .put("hits", hitCount)
      .put("misses", missCount)
      .put("rows", merged)
      .put("message", "$hitCount hit(s), $missCount miss(es). Misses are not billed.")
  }

  private fun readBatch(context: Context): JSONObject? {
    return try {
      val text = LeadAgentStore.tracerfyBatchFile(context).takeIf { it.exists() }?.readText().orEmpty()
      if (text.trim().startsWith("{")) JSONObject(text) else null
    } catch (_: Exception) {
      null
    }
  }

  private fun selectQueues(batch: JSONObject?, queueIdsJson: String?): JSONArray {
    val all = batch?.optJSONArray("queues") ?: JSONArray()
    val wanted = parseIdSet(queueIdsJson)
    if (wanted.isEmpty()) return all
    val out = JSONArray()
    for (i in 0 until all.length()) {
      val row = all.optJSONObject(i) ?: continue
      if (row.optInt("id") in wanted) out.put(row)
    }
    return out
  }

  private fun parseIdSet(queueIdsJson: String?): Set<Int> {
    val text = queueIdsJson?.trim().orEmpty()
    if (text.isBlank() || text == "null") return emptySet()
    return try {
      val arr = if (text.startsWith("[")) JSONArray(text) else JSONArray().put(text.toInt())
      buildSet {
        for (i in 0 until arr.length()) {
          val n = arr.optInt(i, arr.optString(i).toIntOrNull() ?: 0)
          if (n != 0) add(n)
        }
      }
    } catch (_: Exception) {
      emptySet()
    }
  }

  private var queuesCacheAt = 0L
  private var queuesCache: JSONArray? = null

  private fun queuePending(key: String, id: Int): Boolean {
    val now = System.currentTimeMillis()
    var list = queuesCache
    if (list == null || now - queuesCacheAt > 20_000L) {
      val res = try {
        request(key, "GET", BASE + "/v1/api/queues/", null)
      } catch (_: Exception) {
        return true
      }
      if (res.code == 429) return true
      list = if (res.body.trim().startsWith("[")) JSONArray(res.body) else null
      if (list != null) {
        queuesCache = list
        queuesCacheAt = now
      }
    }
    val rows = list ?: return true
    for (i in 0 until rows.length()) {
      val row = rows.optJSONObject(i) ?: continue
      if (row.optInt("id") == id) return row.optBoolean("pending")
    }
    return true
  }

  private fun sliceRows(rows: JSONArray, start: Int, count: Int): JSONArray {
    val out = JSONArray()
    if (count <= 0) return out
    val end = minOf(rows.length(), start + count)
    for (i in start until end) {
      rows.optJSONObject(i)?.let { out.put(it) }
    }
    return out
  }

  private fun mergeSlice(into: JSONArray, submitted: JSONArray, hits: JSONArray, queueId: Int) {
    val pool = mutableListOf<JSONObject>()
    for (i in 0 until hits.length()) {
      hits.optJSONObject(i)?.let { pool.add(it) }
    }
    var addressMatches = 0
    val used = BooleanArray(pool.size)
    val matchedHit = arrayOfNulls<JSONObject>(submitted.length())
    for (i in 0 until submitted.length()) {
      val row = submitted.optJSONObject(i) ?: continue
      val key = addressKey(row.optString("address"), row.optString("city"), row.optString("state"))
      val idx = pool.indexOfFirstIndexed(used) { hit ->
        addressKey(hit.optString("address"), hit.optString("city"), hit.optString("state")) == key
      }
      if (idx >= 0) {
        used[idx] = true
        matchedHit[i] = pool[idx]
        addressMatches++
      }
    }
    val zipByIndex = addressMatches == 0 && pool.size == submitted.length() && submitted.length() > 0
    for (i in 0 until submitted.length()) {
      val row = submitted.optJSONObject(i) ?: continue
      val hit = if (zipByIndex) pool.getOrNull(i) else matchedHit[i]
      into.put(resultRow(row, hit, queueId))
    }
    if (!zipByIndex) {
      for (i in pool.indices) {
        if (!used[i]) into.put(resultRow(JSONObject(), pool[i], queueId))
      }
    }
  }

  private inline fun List<JSONObject>.indexOfFirstIndexed(used: BooleanArray, predicate: (JSONObject) -> Boolean): Int {
    for (i in indices) {
      if (!used[i] && predicate(this[i])) return i
    }
    return -1
  }

  private fun resultRow(submitted: JSONObject, hit: JSONObject?, queueId: Int): JSONObject {
    val source = hit ?: submitted
    val phones = phonesOf(hit)
    val miss = phones.length() == 0
    val first = source.optString("first_name").ifBlank { submitted.optString("first_name") }
    val last = source.optString("last_name").ifBlank { submitted.optString("last_name") }
    return JSONObject()
      .put("first_name", first)
      .put("last_name", last)
      .put("address", source.optString("address").ifBlank { submitted.optString("address") })
      .put("city", source.optString("city").ifBlank { submitted.optString("city") })
      .put("state", source.optString("state").ifBlank { submitted.optString("state") })
      .put("zip", source.optString("zip").ifBlank { submitted.optString("zip") })
      .put("email", firstEmail(hit))
      .put("phones", phones)
      .put("miss", miss)
      .put("billed", !miss)
      .put("queueId", queueId)
  }

  private fun phonesOf(hit: JSONObject?): JSONArray {
    val arr = JSONArray()
    if (hit == null) return arr
    val seen = linkedSetOf<String>()
    fun add(raw: String) {
      val digits = raw.filter { it.isDigit() }
      val norm = when {
        digits.length == 10 -> digits
        digits.length == 11 && digits.startsWith("1") -> digits.substring(1)
        digits.length > 11 -> digits
        else -> return
      }
      if (norm.length >= 10 && seen.add(norm)) arr.put(norm)
    }
    add(hit.optString("primary_phone"))
    for (i in 1..5) add(hit.optString("mobile_$i"))
    for (i in 1..3) add(hit.optString("landline_$i"))
    val fullPhones = hit.optJSONObject("full_dataset")?.optJSONArray("phones")
    if (fullPhones != null) {
      for (i in 0 until fullPhones.length()) {
        add(fullPhones.optJSONObject(i)?.optString("number").orEmpty())
      }
    }
    return arr
  }

  private fun firstEmail(hit: JSONObject?): String {
    if (hit == null) return ""
    val direct = hit.optString("email_1")
    if (direct.isNotBlank()) return direct
    val emails = hit.optJSONObject("full_dataset")?.optJSONArray("emails") ?: return ""
    return emails.optJSONObject(0)?.optString("email").orEmpty()
  }

  private fun postTrace(key: String, rows: JSONArray, traceType: String): JSONObject {
    val endpoint = BASE + TRACE_PATH
    val fields = linkedMapOf(
      "json_data" to rows.toString(),
      "address_column" to "address",
      "city_column" to "city",
      "state_column" to "state",
      "zip_column" to "zip",
      "first_name_column" to "first_name",
      "last_name_column" to "last_name",
      "mail_address_column" to "mail_address",
      "mail_city_column" to "mail_city",
      "mail_state_column" to "mail_state",
      "mailing_zip_column" to "mailing_zip",
      "trace_type" to traceType,
    )
    val res = request(key, "POST", endpoint, fields)
      val status = classifyStatus(endpoint, res, statusProbe = false)
      if (status.optString("kind") != "ok") {
        return status.put("mismatch", status.optString("kind").startsWith("mismatch"))
      }
    val json = JSONObject(res.body.trim())
    val queueId = json.optInt("queue_id")
    if (queueId == 0) {
      return JSONObject()
        .put("ok", false)
        .put("kind", "unexpected_status")
        .put("http", res.code)
        .put("endpoint", endpoint)
        .put("message", "Tracerfy accepted the batch but did not return a queue id.")
    }
    return JSONObject()
      .put("ok", true)
      .put("http", res.code)
      .put("queue_id", queueId)
      .put("message", json.optString("message"))
  }

  /**
   * Account-status classification. HTML, a redirect, or 404 means the base URL is not
   * the Tracerfy JSON API (the marketing site does this). 401/403 means the host is right
   * and the key or account was rejected.
   */
  fun classifyStatus(endpoint: String, res: HttpResult, statusProbe: Boolean = true): JSONObject {
    val trimmed = res.body.trim()
    val type = res.contentType.lowercase()
    val html = type.contains("text/html") || trimmed.startsWith("<") || trimmed.startsWith("<!", ignoreCase = true)
    val base = JSONObject().put("http", res.code).put("endpoint", endpoint)
    if (res.code in 300..399) {
      val where = res.location.ifBlank { "(no Location header)" }
      return base
        .put("ok", false)
        .put("kind", "mismatch_redirect")
        .put("message", "Base URL mismatch: HTTP ${res.code} redirect to $where. Expected JSON from $endpoint with no redirect.")
    }
    if (html) {
      val notFound = if (res.code == 404) " Endpoint not found." else ""
      return base
        .put("ok", false)
        .put("kind", "mismatch_html")
        .put("message", "Base URL mismatch: HTTP ${res.code} returned HTML, not Tracerfy JSON.$notFound Expected $endpoint.")
    }
    if (res.code == 404) {
      return if (statusProbe) {
        base
          .put("ok", false)
          .put("kind", "mismatch_not_found")
          .put("message", "Base URL mismatch: status endpoint was not found (HTTP 404). Expected $endpoint.")
      } else {
        base
          .put("ok", false)
          .put("kind", "not_found")
          .put("message", "Tracerfy could not find that job (HTTP 404). " + detailMessage(trimmed))
      }
    }
    if (res.code == 401) {
      return base
        .put("ok", false)
        .put("kind", "auth")
        .put("message", "Tracerfy rejected this API key (HTTP 401). " + detailMessage(trimmed))
    }
    if (res.code == 403) {
      return base
        .put("ok", false)
        .put("kind", "forbidden")
        .put("message", "Tracerfy refused the account (HTTP 403). " + detailMessage(trimmed))
    }
    if (res.code in 200..299 && trimmed.startsWith("{")) {
      val json = JSONObject(trimmed)
      val looksLikeStatus = json.has("balance") || json.has("total_queues") || json.has("queue_id") || json.has("meta")
      if (!looksLikeStatus) {
        return base
          .put("ok", false)
          .put("kind", "unexpected_status")
          .put("message", "Unexpected JSON from $endpoint (HTTP ${res.code}). " + detailMessage(trimmed))
      }
      val out = base.put("ok", true).put("kind", "ok").put("message", "Tracerfy key works.")
      if (json.has("balance")) out.put("balance", json.optInt("balance"))
      if (json.has("total_queues")) out.put("totalQueues", json.optInt("total_queues"))
      if (json.has("queues_pending")) out.put("queuesPending", json.optInt("queues_pending"))
      return out
    }
    if (res.code in 200..299 && trimmed.startsWith("[")) {
      return base.put("ok", true).put("kind", "ok").put("message", "Tracerfy key works.")
    }
    return base
      .put("ok", false)
      .put("kind", "unexpected_status")
      .put("message", "Unexpected HTTP ${res.code} from $endpoint. " + detailMessage(trimmed))
  }

  private fun classifyQueue(endpoint: String, res: HttpResult): JSONObject {
    val trimmed = res.body.trim()
    val status = classifyStatus(endpoint, res, statusProbe = false)
    if (trimmed.startsWith("[") && res.code in 200..299 && !status.optString("kind").startsWith("mismatch")) {
      return status.put("hits", JSONArray(trimmed)).put("kind", "ok").put("ok", true)
    }
    if (status.optString("kind") != "ok") return status
    return status.put("hits", JSONArray())
  }

  private fun detailMessage(body: String): String {
    if (body.isBlank()) return ""
    if (!body.startsWith("{") && !body.startsWith("[")) return body.take(180)
    return try {
      if (body.startsWith("[")) return body.take(180)
      val json = JSONObject(body)
      val detail = json.opt("detail")
      val fromDetail = when (detail) {
        is String -> detail
        is JSONObject -> detail.toString()
        is JSONArray -> detail.toString()
        else -> ""
      }
      val error = json.optString("error")
      val fromMessages = json.optJSONArray("messages")?.optJSONObject(0)?.optString("message").orEmpty()
      (fromDetail.ifBlank { error }.ifBlank { fromMessages }.ifBlank { body }).take(180)
    } catch (_: Exception) {
      body.take(180)
    }
  }

  private fun request(key: String, method: String, endpoint: String, fields: Map<String, String>?): HttpResult {
    val conn = URL(endpoint).openConnection() as HttpURLConnection
    conn.requestMethod = method
    conn.instanceFollowRedirects = false
    conn.connectTimeout = 20_000
    conn.readTimeout = 60_000
    conn.setRequestProperty("Accept", "application/json")
    conn.setRequestProperty("User-Agent", USER_AGENT)
    conn.setRequestProperty("Authorization", "Bearer $key")
    try {
      if (fields != null) {
        val boundary = "----AiBhive" + System.nanoTime().toString(16)
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
        val payload = buildString {
          for ((name, value) in fields) {
            append("--").append(boundary).append("\r\n")
            append("Content-Disposition: form-data; name=\"").append(name).append("\"\r\n\r\n")
            append(value).append("\r\n")
          }
          append("--").append(boundary).append("--\r\n")
        }
        conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
      }
      val code = conn.responseCode
      val stream = if (code in 200..299) conn.inputStream else conn.errorStream
      val body = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
      return HttpResult(
        code = code,
        contentType = conn.contentType.orEmpty(),
        location = conn.getHeaderField("Location").orEmpty(),
        body = body,
      )
    } finally {
      conn.disconnect()
    }
  }

  private fun chunk(rows: JSONArray, size: Int): List<JSONArray> {
    val out = mutableListOf<JSONArray>()
    var current = JSONArray()
    for (i in 0 until rows.length()) {
      current.put(rows.getJSONObject(i))
      if (current.length() == size) {
        out.add(current)
        current = JSONArray()
      }
    }
    if (current.length() > 0) out.add(current)
    return out
  }

  private fun fillMailFromProperty(rows: JSONArray) {
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      if (row.optString("mail_address").isBlank()) row.put("mail_address", row.optString("address"))
      if (row.optString("mail_city").isBlank()) row.put("mail_city", row.optString("city"))
      if (row.optString("mail_state").isBlank()) row.put("mail_state", row.optString("state"))
      if (row.optString("mailing_zip").isBlank()) row.put("mailing_zip", row.optString("zip"))
    }
  }

  private fun normalizeRecord(raw: JSONObject): JSONObject? {
    var address = firstNonBlank(raw, "address", "property_address", "street", "propertyAddress")
    var city = firstNonBlank(raw, "city", "property_city")
    var state = stateCode(firstNonBlank(raw, "state", "property_state", "st"))
    var zip = firstNonBlank(raw, "zip", "zip_code", "postal")
    if (city.isBlank() || state.isBlank()) {
      val split = splitAddress(address)
      if (split != null) {
        address = split.street
        if (city.isBlank()) city = split.city
        if (state.isBlank()) state = split.state
        if (zip.isBlank()) zip = split.zip
      }
    }
    if (address.isBlank() || city.isBlank() || state.isBlank()) return null
    var first = firstNonBlank(raw, "first_name", "firstName", "first")
    var last = firstNonBlank(raw, "last_name", "lastName", "last")
    if (first.isBlank() && last.isBlank()) {
      val name = firstNonBlank(raw, "name", "owner", "owner_name")
      val parts = splitName(name)
      first = parts.first
      last = parts.second
    }
    return JSONObject()
      .put("address", address)
      .put("city", city)
      .put("state", state)
      .put("zip", zip)
      .put("first_name", first)
      .put("last_name", last)
      .put("mail_address", firstNonBlank(raw, "mail_address", "mailing_address", "mailAddress"))
      .put("mail_city", firstNonBlank(raw, "mail_city", "mailing_city", "mailCity"))
      .put("mail_state", stateCode(firstNonBlank(raw, "mail_state", "mailing_state", "mailState")))
      .put("mailing_zip", firstNonBlank(raw, "mailing_zip", "mail_zip", "mailingZip"))
  }

  private data class SplitAddress(val street: String, val city: String, val state: String, val zip: String)

  private fun splitAddress(address: String): SplitAddress? {
    val parts = address.split(",").map { it.trim() }.filter { it.isNotBlank() }
    if (parts.size < 3) return null
    val tail = parts.last()
    val stateZip = Regex("^([A-Za-z]{2})(?:\\s+(\\d{5}(?:-\\d{4})?))?$").find(tail) ?: return null
    val state = stateCode(stateZip.groupValues[1])
    if (state.isBlank()) return null
    return SplitAddress(parts.dropLast(2).joinToString(", "), parts[parts.size - 2], state, stateZip.groupValues[2])
  }

  private fun splitName(name: String): Pair<String, String> {
    val trimmed = name.trim()
    if (trimmed.isBlank()) return "" to ""
    if (trimmed.contains(",")) {
      val bits = trimmed.split(",").map { it.trim() }
      val last = bits.firstOrNull().orEmpty()
      val first = bits.drop(1).joinToString(" ").trim()
      return first to last
    }
    val bits = trimmed.split(Regex("\\s+"))
    if (bits.size == 1) return bits[0] to ""
    return bits.first() to bits.drop(1).joinToString(" ")
  }

  private fun firstNonBlank(raw: JSONObject, vararg keys: String): String {
    for (key in keys) {
      val value = raw.optString(key).trim()
      if (value.isNotBlank() && !value.equals("n/a", ignoreCase = true)) return value
    }
    return ""
  }

  private fun addressKey(address: String, city: String, state: String): String {
    fun norm(value: String) = value.lowercase().replace(Regex("[^a-z0-9]+"), " ").trim()
    return norm(address) + "|" + norm(city) + "|" + norm(state)
  }

  private fun stateCode(raw: String): String {
    val s = raw.trim()
    if (s.length == 2 && s.all { it.isLetter() }) return s.uppercase()
    return STATES[s.lowercase()] ?: ""
  }

  private val STATES = mapOf(
    "alabama" to "AL",
    "alaska" to "AK",
    "arizona" to "AZ",
    "arkansas" to "AR",
    "california" to "CA",
    "colorado" to "CO",
    "connecticut" to "CT",
    "delaware" to "DE",
    "district of columbia" to "DC",
    "florida" to "FL",
    "georgia" to "GA",
    "hawaii" to "HI",
    "idaho" to "ID",
    "illinois" to "IL",
    "indiana" to "IN",
    "iowa" to "IA",
    "kansas" to "KS",
    "kentucky" to "KY",
    "louisiana" to "LA",
    "maine" to "ME",
    "maryland" to "MD",
    "massachusetts" to "MA",
    "michigan" to "MI",
    "minnesota" to "MN",
    "mississippi" to "MS",
    "missouri" to "MO",
    "montana" to "MT",
    "nebraska" to "NE",
    "nevada" to "NV",
    "new hampshire" to "NH",
    "new jersey" to "NJ",
    "new mexico" to "NM",
    "new york" to "NY",
    "north carolina" to "NC",
    "north dakota" to "ND",
    "ohio" to "OH",
    "oklahoma" to "OK",
    "oregon" to "OR",
    "pennsylvania" to "PA",
    "rhode island" to "RI",
    "south carolina" to "SC",
    "south dakota" to "SD",
    "tennessee" to "TN",
    "texas" to "TX",
    "utah" to "UT",
    "vermont" to "VT",
    "virginia" to "VA",
    "washington" to "WA",
    "west virginia" to "WV",
    "wisconsin" to "WI",
    "wyoming" to "WY",
  )
}
