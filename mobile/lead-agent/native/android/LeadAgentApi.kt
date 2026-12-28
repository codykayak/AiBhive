package com.aibhive.leadagent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.telephony.SmsManager
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

object LeadAgentApi {
  data class Beat(
    val startHour: Int,
    val startHourWeekend: Int,
    val endHour: Int,
    val minDelay: Int,
    val maxDelay: Int,
    val dailyLimit: Int,
    val serverSent: Int,
    val pendingAction: String?,
    val pendingId: String?,
    val pendingTo: String?,
    val pendingBody: String?,
    val abTestMode: Boolean = false,
  )

  data class TestOutcome(val result: String, val error: String)

  const val DEFAULT_TEST_BODY =
    "Test from Lead Agent Ops: pipeline armed. Weekday first text 9 AM Pacific, weekends 11 AM."
  const val MACROREI_OWNER_PHONE = "+15413212630"

  private fun connection(context: Context, path: String, method: String): HttpURLConnection {
    val url = URL(LeadAgentStore.apiBase(context) + path)
    val conn = url.openConnection() as HttpURLConnection
    conn.requestMethod = method
    conn.connectTimeout = 20_000
    conn.readTimeout = 30_000
    conn.setRequestProperty("Accept", "application/json")
    conn.setRequestProperty("Content-Type", "application/json")
    conn.setRequestProperty("X-Lead-Agent-Secret", LeadAgentStore.secret(context))
    conn.setRequestProperty("X-Lead-Agent-Uid", LeadAgentStore.uid(context))
    return conn
  }

  private fun readResponse(conn: HttpURLConnection): JSONObject {
    val code = conn.responseCode
    val stream = if (code in 200..299) conn.inputStream else conn.errorStream
    val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
    val json = if (text.trim().startsWith("{")) JSONObject(text) else JSONObject()
    json.put("_http", code)
    return json
  }

  fun get(context: Context, path: String): JSONObject {
    val conn = connection(context, path, "GET")
    return try {
      readResponse(conn)
    } finally {
      conn.disconnect()
    }
  }

  fun post(context: Context, path: String, body: JSONObject): JSONObject {
    val conn = connection(context, path, "POST")
    conn.doOutput = true
    return try {
      conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      readResponse(conn)
    } finally {
      conn.disconnect()
    }
  }

  @Suppress("DEPRECATION")
  fun sendSms(phone: String, body: String) {
    val mgr = SmsManager.getDefault()
    val parts = mgr.divideMessage(body)
    if (parts.size > 1) {
      mgr.sendMultipartTextMessage(phone, null, parts, null, null)
    } else {
      mgr.sendTextMessage(phone, null, body, null, null)
    }
  }

  fun hasSmsPermission(context: Context): Boolean {
    return context.checkSelfPermission(Manifest.permission.SEND_SMS) == PackageManager.PERMISSION_GRANTED
  }

  fun granted(context: Context, permission: String): String {
    return if (context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) "granted" else "denied"
  }

  fun notificationListenerEnabled(context: Context): Boolean {
    val enabled = android.provider.Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners").orEmpty()
    return enabled.split(':').any { it.contains(context.packageName) }
  }

  fun livePermissionReport(context: Context): JSONObject {
    val report = JSONObject()
      .put("SEND_SMS", granted(context, Manifest.permission.SEND_SMS))
      .put("RECEIVE_SMS", granted(context, Manifest.permission.RECEIVE_SMS))
      .put("READ_SMS", granted(context, Manifest.permission.READ_SMS))
      .put("READ_CONTACTS", granted(context, Manifest.permission.READ_CONTACTS))
      .put("POST_NOTIFICATIONS", if (android.os.Build.VERSION.SDK_INT < 33) "granted" else granted(context, Manifest.permission.POST_NOTIFICATIONS))
      .put("NOTIFICATION_LISTENER", if (notificationListenerEnabled(context)) "granted" else "denied")
      .put("at", isoUtc(System.currentTimeMillis()))
    val saved = LeadAgentStore.permissionReport(context)
    if (saved.startsWith("{")) {
      try {
        val prev = JSONObject(saved)
        if (prev.has("denialCount")) report.put("denialCount", prev.opt("denialCount"))
      } catch (_: Exception) {
        /* keep live flags */
      }
    }
    return report
  }

  fun refreshCache(context: Context) {
    val id = LeadAgentStore.businessId(context)
    try {
      val businesses = get(context, "/api/lead-agent/businesses")
      val arr = businesses.optJSONArray("businesses") ?: JSONArray()
      for (i in 0 until arr.length()) {
        val row = arr.optJSONObject(i) ?: continue
        if (row.optString("id") == id) {
          LeadAgentStore.writeText(LeadAgentStore.businessFile(context), row.toString())
          break
        }
      }
    } catch (e: Exception) {
      LeadAgentStore.log(context, "business sync failed")
    }
    try {
      val leads = get(context, "/api/lead-agent/businesses/$id/leads")
      val arr = leads.optJSONArray("leads") ?: JSONArray()
      if (arr.length() > 0) {
        LeadAgentStore.writeText(LeadAgentStore.leadsFile(context), arr.toString())
      }
    } catch (e: Exception) {
      LeadAgentStore.log(context, "lead sync failed")
    }
  }

  fun heartbeat(
    context: Context,
    commandId: String? = null,
    commandResult: String? = null,
    commandError: String? = null,
  ): Beat {
    val id = LeadAgentStore.businessId(context)
    val body = JSONObject()
      .put("running", LeadAgentStore.isEnabled(context))
      .put("alive", true)
      .put("sentToday", LeadAgentStore.sentToday(context))
      .put("appVersion", BuildConfig.VERSION_NAME)
    val last = LeadAgentStore.lastSendAtMillis(context)
    if (last > 0) body.put("lastSendAt", isoUtc(last))
    if (!commandId.isNullOrBlank()) {
      body.put("commandId", commandId)
      body.put("commandResult", commandResult ?: "acked")
      if (!commandError.isNullOrBlank()) body.put("commandError", commandError.take(300))
    }
    body.put("permissions", livePermissionReport(context))
    val cached = cachedBeat(context)
    val res = try {
      post(context, "/api/lead-agent/businesses/$id/automation/heartbeat", body)
    } catch (e: Exception) {
      val msg = (e.message ?: e.javaClass.simpleName).take(180)
      LeadAgentStore.noteHeartbeat(context, false, 0, msg)
      LeadAgentStore.log(context, "heartbeat failed: $msg")
      return cached
    }
    val code = res.optInt("_http")
    if (code !in 200..299) {
      val err = res.optString("error").ifBlank { "HTTP $code" }.take(180)
      LeadAgentStore.noteHeartbeat(context, false, code, err)
      LeadAgentStore.log(context, "heartbeat HTTP $code $err")
      return cached
    }
    LeadAgentStore.noteHeartbeat(context, true, code, "")
    LeadAgentStore.log(context, "heartbeat ok HTTP $code")
    val pending = res.optJSONObject("pendingCommand")
    return Beat(
      startHour = res.optInt("sendWindowStart", cached.startHour),
      startHourWeekend = res.optInt("sendWindowStartWeekend", cached.startHourWeekend),
      endHour = res.optInt("sendWindowEnd", cached.endHour),
      minDelay = res.optInt("minDelayMinutes", cached.minDelay),
      maxDelay = res.optInt("maxDelayMinutes", cached.maxDelay),
      dailyLimit = res.optInt("dailySmsLimit", cached.dailyLimit),
      serverSent = res.optInt("sentToday", cached.serverSent),
      pendingAction = pending?.optString("action")?.ifBlank { null },
      pendingId = pending?.optString("id")?.ifBlank { null },
      pendingTo = pending?.optString("to")?.ifBlank { null },
      pendingBody = pending?.optString("body")?.ifBlank { null },
      abTestMode = res.optBoolean("abTestWindow") || res.optString("smsOpenerMode") == "ab_test",
    )
  }

  fun applyCommand(context: Context, beat: Beat): String? {
    val action = beat.pendingAction ?: return null
    val id = beat.pendingId ?: return null
    if (id == LeadAgentStore.lastAckedCommand(context)) {
      if (action == "test" && LeadAgentStore.lastTestResult(context).isNotBlank()) {
        try {
          heartbeat(context, id, LeadAgentStore.lastTestResult(context), prefsTestError(context))
        } catch (_: Exception) {
          /* still pending on the server; the next heartbeat reports the same result */
        }
      }
      return null
    }
    if (action == "test") {
      val outcome = sendOwnerTest(context, beat.pendingTo, beat.pendingBody)
      LeadAgentStore.noteTest(context, outcome.result, outcome.error)
      LeadAgentStore.setAckedCommand(context, id)
      LeadAgentStore.log(context, "test ${outcome.result}${if (outcome.error.isBlank()) "" else " ${outcome.error}"}")
      try {
        heartbeat(context, id, outcome.result, outcome.error)
      } catch (_: Exception) {
        /* acked locally so the same command cannot send a second text */
      }
      return "test"
    }
    when (action) {
      "stop" -> LeadAgentStore.setEnabled(context, false)
      "start", "restart" -> LeadAgentStore.setEnabled(context, true)
      else -> {
        LeadAgentStore.setAckedCommand(context, id)
        LeadAgentStore.log(context, "unknown command $action")
        try {
          heartbeat(context, id, "failed", "unknown action")
        } catch (_: Exception) {
          /* leave it pending on the server if the report did not land */
        }
        return action
      }
    }
    LeadAgentStore.setAckedCommand(context, id)
    LeadAgentStore.log(context, "command $action")
    try {
      heartbeat(context, id, "acked")
    } catch (_: Exception) {
      /* next loop retries via pending still set if ack failed; ackedCommand prevents double apply */
    }
    return action
  }

  /** One SMS through the same SmsManager path as outreach. Does not count toward the daily cap. */
  fun sendOwnerTest(context: Context, to: String?, body: String?): TestOutcome {
    val phone = to?.trim().orEmpty()
    val text = body?.trim().orEmpty().ifBlank { DEFAULT_TEST_BODY }
    if (!hasSmsPermission(context)) return TestOutcome("failed", "SEND_SMS not granted")
    if (phone.isBlank()) return TestOutcome("failed", "missing destination")
    val allowed = ownerTestNumber(context)
    if (allowed.isBlank() || phoneDigits(phone) != phoneDigits(allowed)) {
      return TestOutcome("failed", "destination not allowed")
    }
    return try {
      sendSms(phone, text)
      TestOutcome("sent", "")
    } catch (e: Exception) {
      TestOutcome("failed", (e.message ?: e.javaClass.simpleName).take(180))
    }
  }

  private fun prefsTestError(context: Context): String {
    return LeadAgentStore.prefs(context).getString("testError", "").orEmpty()
  }

  private fun ownerTestNumber(context: Context): String {
    val cached = try {
      val text = LeadAgentStore.businessFile(context).takeIf { it.exists() }?.readText().orEmpty()
      if (text.startsWith("{")) JSONObject(text) else JSONObject()
    } catch (_: Exception) {
      JSONObject()
    }
    val fromBusiness = cached.optString("phoneE164")
    if (fromBusiness.isNotBlank()) return fromBusiness
    if (LeadAgentStore.businessId(context) == "macrorei" || cached.optString("id") == "macrorei") {
      return MACROREI_OWNER_PHONE
    }
    return ""
  }

  private fun phoneDigits(phone: String): String {
    val digits = phone.filter { it.isDigit() }
    return when {
      digits.length == 10 -> "1$digits"
      else -> digits
    }
  }

  fun flushInbound(context: Context) {
    val queued = LeadAgentStore.drainInbound(context)
    val keep = JSONArray()
    for (i in 0 until queued.length()) {
      val row = queued.optJSONObject(i) ?: continue
      val ok = forwardInbound(
        context,
        row.optString("from"),
        row.optString("body"),
        enqueueOnFailure = false,
        historical = row.optBoolean("historical"),
        channel = row.optString("channel").ifBlank { "sms" },
      )
      if (!ok) keep.put(row)
    }
    if (keep.length() > 0) {
      LeadAgentStore.prefs(context).edit().putString("inboundQueue", keep.toString()).apply()
    }
  }

  fun forwardInbound(
    context: Context,
    from: String,
    body: String,
    enqueueOnFailure: Boolean = true,
    mediaOnly: Boolean = false,
    isGroup: Boolean = false,
    historical: Boolean = false,
    channel: String = "sms",
  ): Boolean {
    if (from.isBlank() || (body.isBlank() && !mediaOnly)) return true
    val id = LeadAgentStore.businessId(context)
    val contact = lookupContact(context, from)
    val payload = JSONObject()
      .put("from", from)
      .put("body", body)
      .put("mediaOnly", mediaOnly || body.isBlank())
      .put("isGroup", isGroup)
      .put("contactsChecked", contact.checked)
      .put("inContacts", contact.inContacts)
      .put("contactName", contact.name)
      .put("historical", historical)
      .put("channel", channel)
    return try {
      val res = post(context, "/api/lead-agent/businesses/$id/inbound", payload)
      if (res.optInt("_http") !in 200..299) {
        if (enqueueOnFailure) LeadAgentStore.enqueueInbound(context, from, body, historical = historical, channel = channel)
        false
      } else {
        val notify = if (historical) null else res.optJSONObject("notify")
        if (notify != null) {
          AutoReplyNotifier.showNotice(context, notify.optString("title"), notify.optString("body"))
        }
        val draft = if (historical) null else res.optJSONObject("draft")
        if (draft != null) {
          AutoReplyNotifier.showDraft(context, draft.optString("id"), draft.optString("to"), draft.optString("body"))
        }
        val scheduled = res.optJSONObject("scheduled")
        val notBefore = scheduled?.optString("notBefore").orEmpty()
        if (notBefore.isNotBlank()) scheduleAutoReplyWake(context, notBefore)
        LeadAgentStore.log(context, "inbound ${res.optString("decision")} ${res.optString("reason")}")
        true
      }
    } catch (_: Exception) {
      if (enqueueOnFailure) LeadAgentStore.enqueueInbound(context, from, body, historical = historical, channel = channel)
      false
    }
  }

  /** Sends only replies the server already queued. Does not call outbound-next. */
  fun flushDueAutoReplies(context: Context): Long {
    if (!hasSmsPermission(context)) return 0L
    val id = LeadAgentStore.businessId(context)
    val res = try {
      post(context, "/api/lead-agent/businesses/$id/auto-replies/pull", JSONObject())
    } catch (_: Exception) {
      return 0L
    }
    if (res.optInt("_http") !in 200..299) return 0L
    val due = res.optJSONArray("due") ?: JSONArray()
    for (i in 0 until due.length()) {
      val row = due.optJSONObject(i) ?: continue
      val queueId = row.optString("id")
      val to = row.optString("to")
      val text = row.optString("body")
      if (queueId.isBlank() || to.isBlank() || text.isBlank()) continue
      if (LeadAgentStore.wasAutoReplySent(context, queueId)) {
        try {
          post(context, "/api/lead-agent/businesses/$id/auto-replies/$queueId/sent", JSONObject())
        } catch (_: Exception) {
          /* retry the ack next loop */
        }
        continue
      }
      try {
        sendSms(to, text)
        LeadAgentStore.markAutoReplySent(context, queueId)
        post(context, "/api/lead-agent/businesses/$id/auto-replies/$queueId/sent", JSONObject())
        LeadAgentStore.log(context, "auto-reply $to")
      } catch (e: Exception) {
        LeadAgentStore.log(context, "auto-reply failed")
      }
    }
    val next = res.optString("nextNotBefore")
    if (next.isNotBlank()) scheduleAutoReplyWake(context, next)
    return parseIsoMillis(next)
  }

  fun approveDraft(context: Context, draftId: String) {
    val id = LeadAgentStore.businessId(context)
    val res = post(context, "/api/lead-agent/businesses/$id/inbound-drafts/$draftId/approve", JSONObject())
    val notBefore = res.optString("notBefore")
    if (notBefore.isNotBlank()) scheduleAutoReplyWake(context, notBefore)
    flushDueAutoReplies(context)
  }

  private fun scheduleAutoReplyWake(context: Context, iso: String) {
    val at = parseIsoMillis(iso)
    if (at <= 0L) return
    AutomationAlarms.scheduleAutoReply(context, at)
  }

  private fun parseIsoMillis(iso: String): Long {
    if (iso.isBlank()) return 0L
    return try {
      java.time.Instant.parse(iso).toEpochMilli()
    } catch (_: Exception) {
      0L
    }
  }

  private data class ContactHit(val checked: Boolean, val inContacts: Boolean, val name: String)

  private fun lookupContact(context: Context, phone: String): ContactHit {
    if (context.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
      return ContactHit(checked = false, inContacts = false, name = "")
    }
    val uri = android.net.Uri.withAppendedPath(
      android.provider.ContactsContract.PhoneLookup.CONTENT_FILTER_URI,
      android.net.Uri.encode(phone),
    )
    return try {
      context.contentResolver.query(
        uri,
        arrayOf(android.provider.ContactsContract.PhoneLookup.DISPLAY_NAME),
        null,
        null,
        null,
      )?.use { cursor ->
        if (cursor.moveToFirst()) {
          ContactHit(checked = true, inContacts = true, name = cursor.getString(0) ?: "")
        } else {
          ContactHit(checked = true, inContacts = false, name = "")
        }
      } ?: ContactHit(checked = true, inContacts = false, name = "")
    } catch (_: Exception) {
      ContactHit(checked = false, inContacts = false, name = "")
    }
  }

  fun sendNext(context: Context): Boolean = sendNextDetail(context).optBoolean("ok")

  fun sendNextDetail(context: Context): JSONObject {
    if (!hasSmsPermission(context)) return outboundResult(false, "sms_permission", 0)
    val id = LeadAgentStore.businessId(context)
    val body = JSONObject()
    val leads = LeadAgentStore.readLeads(context)
    if (leads.length() > 0) body.put("leads", leads)
    val exclude = LeadAgentStore.sentPhones(context)
    if (exclude.length() > 0) body.put("excludePhones", exclude)
    val res = try {
      post(context, "/api/lead-agent/businesses/$id/outbound-next", body)
    } catch (e: Exception) {
      LeadAgentStore.log(context, "outbound-next failed")
      return outboundResult(false, "outbound_failed", 0)
    }
    val code = res.optInt("_http")
    if (code == 429 || res.optBoolean("done") || code !in 200..299) {
      val reason = res.optString("error").ifBlank { res.optString("reason").ifBlank { "no_leads" } }
      LeadAgentStore.log(context, reason)
      return outboundResult(false, reason, code)
    }
    val phone = res.optString("phone")
    val text = res.optString("body")
    val leadId = res.optString("leadId")
    if (phone.isBlank() || text.isBlank()) return outboundResult(false, "no_leads", code)
    sendSms(phone, text)
    LeadAgentStore.markSent(context, phone)
    LeadAgentStore.log(context, "sent $phone")
    try {
      post(
        context,
        "/api/lead-agent/businesses/$id/device-sent",
        JSONObject().put("leadId", leadId).put("to", phone).put("body", text).put("automated", true),
      )
    } catch (_: Exception) {
      LeadAgentStore.log(context, "device-sent retry later")
    }
    markLeadTexted(context, leadId, phone)
    return outboundResult(true, "sent", code)
  }

  private fun outboundResult(ok: Boolean, reason: String, http: Int): JSONObject {
    return JSONObject().put("ok", ok).put("reason", reason).put("http", http)
  }

  private fun markLeadTexted(context: Context, leadId: String, phone: String) {
    val leads = LeadAgentStore.readLeads(context)
    var changed = false
    for (i in 0 until leads.length()) {
      val row = leads.optJSONObject(i) ?: continue
      val same = (leadId.isNotBlank() && row.optString("id") == leadId) || row.optString("phone") == phone
      if (same && row.optString("status") != "texted") {
        row.put("status", "texted")
        changed = true
      }
    }
    if (changed) LeadAgentStore.writeText(LeadAgentStore.leadsFile(context), leads.toString())
  }

  private fun isoUtc(millis: Long): String {
    val fmt = java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", java.util.Locale.US)
    fmt.timeZone = java.util.TimeZone.getTimeZone("UTC")
    return fmt.format(java.util.Date(millis))
  }

  private fun cachedBeat(context: Context): Beat {
    val obj = try {
      val text = LeadAgentStore.businessFile(context).takeIf { it.exists() }?.readText().orEmpty()
      if (text.startsWith("{")) JSONObject(text) else JSONObject()
    } catch (_: Exception) {
      JSONObject()
    }
    val weekday = obj.optInt("sendWindowStart", 9)
    val weekendDefault = if (obj.optString("id") == "macrorei" || obj.optString("id").isBlank()) 11 else weekday
    return Beat(
      startHour = weekday,
      startHourWeekend = obj.optInt("sendWindowStartWeekend", weekendDefault),
      endHour = obj.optInt("sendWindowEnd", 20),
      minDelay = obj.optInt("minDelayMinutes", 6),
      maxDelay = obj.optInt("maxDelayMinutes", 15),
      dailyLimit = obj.optInt("dailySmsLimit", 40),
      serverSent = 0,
      pendingAction = null,
      pendingId = null,
      pendingTo = null,
      pendingBody = null,
      abTestMode = obj.optString("smsOpenerMode") == "ab_test",
    )
  }
}
