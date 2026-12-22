package com.aibhive.leadagent

import android.content.Context
import android.content.SharedPreferences
import android.os.Build
import org.json.JSONArray
import java.io.File

/** Device-protected prefs so boot (including locked boot) and the JS bridge share one store. */
object LeadAgentStore {
  const val BUILTIN_SECRET = "aibhive-lead-agent-device-v1-c7f3"
  const val BUILTIN_UID = "aibhive-lead-agent-workspace"
  const val DEFAULT_API = "https://aibhive.com"
  const val DEFAULT_BUSINESS = "macrorei"

  fun storageContext(context: Context): Context {
    return if (Build.VERSION.SDK_INT >= 24) context.createDeviceProtectedStorageContext() else context
  }

  fun prefs(context: Context): SharedPreferences {
    return storageContext(context).getSharedPreferences("lead_agent_automation", Context.MODE_PRIVATE)
  }

  fun apiBase(context: Context): String {
    return prefs(context).getString("apiBase", DEFAULT_API)?.trimEnd('/') ?: DEFAULT_API
  }

  fun secret(context: Context): String {
    return prefs(context).getString("secret", BUILTIN_SECRET)?.ifBlank { BUILTIN_SECRET } ?: BUILTIN_SECRET
  }

  fun uid(context: Context): String {
    return prefs(context).getString("uid", BUILTIN_UID)?.ifBlank { BUILTIN_UID } ?: BUILTIN_UID
  }

  /** Tracerfy skip-trace token. Empty until the user pastes one in the app. Never a built-in default. */
  fun tracerfyKey(context: Context): String {
    return prefs(context).getString("tracerfyKey", "")?.trim().orEmpty()
  }

  fun setTracerfyKey(context: Context, key: String) {
    prefs(context).edit().putString("tracerfyKey", key.trim()).commit()
  }

  fun tracerfyBatchFile(context: Context) = File(storageContext(context).filesDir, "tracerfy-last-batch.json")

  fun businessId(context: Context): String {
    return prefs(context).getString("businessId", DEFAULT_BUSINESS)?.ifBlank { DEFAULT_BUSINESS } ?: DEFAULT_BUSINESS
  }

  fun isEnabled(context: Context): Boolean {
    return prefs(context).getString("enabled", "1") != "0"
  }

  fun markAutoReplySent(context: Context, id: String) {
    if (id.isBlank()) return
    val ids = autoReplySentIds(context).toMutableList()
    if (!ids.contains(id)) ids.add(id)
    while (ids.size > 40) ids.removeAt(0)
    prefs(context).edit().putString("autoSentIds", ids.joinToString(",")).apply()
  }

  fun wasAutoReplySent(context: Context, id: String): Boolean {
    return autoReplySentIds(context).contains(id)
  }

  private fun autoReplySentIds(context: Context): List<String> {
    return prefs(context).getString("autoSentIds", "").orEmpty().split(',').filter { it.isNotBlank() }
  }

  fun setEnabled(context: Context, enabled: Boolean) {
    prefs(context).edit().putString("enabled", if (enabled) "1" else "0").apply()
  }

  fun setOnboarded(context: Context) {
    prefs(context).edit().putString("onboarded", "1").putString("enabled", "1").apply()
  }

  fun leadsFile(context: Context) = File(storageContext(context).filesDir, "lead-agent-leads.json")

  fun businessFile(context: Context) = File(storageContext(context).filesDir, "lead-agent-business.json")

  fun writeText(file: File, text: String) {
    file.parentFile?.mkdirs()
    file.writeText(text)
  }

  fun readLeads(context: Context): JSONArray {
    return try {
      val text = leadsFile(context).takeIf { it.exists() }?.readText().orEmpty().trim()
      when {
        text.startsWith("[") -> JSONArray(text)
        text.startsWith("{") -> org.json.JSONObject(text).optJSONArray("leads") ?: JSONArray()
        else -> JSONArray()
      }
    } catch (_: Exception) {
      JSONArray()
    }
  }

  fun dayKey(): String = AutomationClock.dayKey()

  fun sentToday(context: Context): Int {
    val p = prefs(context)
    if (p.getString("sentDay", "") != dayKey()) return 0
    return p.getInt("sentCount", 0)
  }

  fun noteServerSent(context: Context, serverSent: Int) {
    val local = sentToday(context)
    val n = maxOf(local, serverSent.coerceAtLeast(0))
    if (n != local) {
      prefs(context).edit().putString("sentDay", dayKey()).putInt("sentCount", n).apply()
    }
  }

  fun markSent(context: Context, phone: String) {
    val p = prefs(context)
    val day = dayKey()
    val prev = if (p.getString("sentDay", "") == day) p.getInt("sentCount", 0) else 0
    val phones = if (p.getString("sentPhonesDay", "") == day) p.getString("sentPhones", "").orEmpty() else ""
    val nextPhones = (phones.split(',').filter { it.isNotBlank() } + phone).distinct().takeLast(80).joinToString(",")
    p.edit()
      .putString("sentDay", day)
      .putInt("sentCount", prev + 1)
      .putLong("lastSendAt", System.currentTimeMillis())
      .putString("sentPhonesDay", day)
      .putString("sentPhones", nextPhones)
      .apply()
  }

  fun nextEligibleAt(context: Context): Long = prefs(context).getLong("nextEligible", 0L)

  fun setNextEligible(context: Context, atMillis: Long) {
    prefs(context).edit().putLong("nextEligible", atMillis).apply()
  }

  fun lastSendAtMillis(context: Context): Long {
    val p = prefs(context)
    if (p.getString("sentDay", "") != dayKey()) return 0L
    return p.getLong("lastSendAt", 0L)
  }

  fun sentPhones(context: Context): JSONArray {
    val p = prefs(context)
    val arr = JSONArray()
    if (p.getString("sentPhonesDay", "") != dayKey()) return arr
    p.getString("sentPhones", "").orEmpty().split(',').filter { it.isNotBlank() }.forEach { arr.put(it) }
    return arr
  }

  /**
   * Today's send target is the live daily cap from the server (dailySmsLimit).
   * Older builds stored a random 5-15 pick per day, which ignored cap changes.
   */
  fun targetForToday(@Suppress("UNUSED_PARAMETER") context: Context, limit: Int): Int = limit.coerceAtLeast(0)

  /** Drops the pre-1.6.1 random daily target cached in prefs (5–15), which capped sends below dailySmsLimit. */
  fun clearLegacyDailyTarget(context: Context) {
    prefs(context).edit().remove("target").remove("targetDay").apply()
  }

  fun cachedDailyLimit(context: Context): Int {
    return try {
      val text = businessFile(context).takeIf { it.exists() }?.readText().orEmpty()
      val obj = if (text.startsWith("{")) org.json.JSONObject(text) else org.json.JSONObject()
      obj.optInt("dailySmsLimit", 25).coerceAtLeast(0)
    } catch (_: Exception) {
      25
    }
  }

  fun lastAckedCommand(context: Context): String {
    return prefs(context).getString("ackedCommand", "").orEmpty()
  }

  fun setAckedCommand(context: Context, id: String) {
    prefs(context).edit().putString("ackedCommand", id).apply()
  }

  fun log(context: Context, line: String) {
    val prev = prefs(context).getString("log", "").orEmpty()
    val stamp = android.text.format.DateFormat.format("HH:mm", java.util.Date())
    val next = (prev + "\n" + stamp + " " + line).takeLast(1600)
    prefs(context).edit().putString("log", next).apply()
  }

  fun enqueueInbound(context: Context, from: String, body: String, historical: Boolean = false, channel: String = "sms") {
    val p = prefs(context)
    val arr = try {
      org.json.JSONArray(p.getString("inboundQueue", "[]"))
    } catch (_: Exception) {
      org.json.JSONArray()
    }
    arr.put(
      org.json.JSONObject()
        .put("from", from)
        .put("body", body)
        .put("at", System.currentTimeMillis())
        .put("historical", historical)
        .put("channel", channel),
    )
    while (arr.length() > 40) arr.remove(0)
    p.edit().putString("inboundQueue", arr.toString()).apply()
  }

  fun rememberInbound(context: Context, from: String, body: String) {
    val fp = RcsNotificationParser.fingerprint(from, body)
    val now = System.currentTimeMillis()
    val arr = inboundFingerprints(context)
    val next = org.json.JSONArray()
    next.put(org.json.JSONObject().put("fp", fp).put("at", now))
    for (i in 0 until arr.length()) {
      val row = arr.optJSONObject(i) ?: continue
      if (row.optString("fp") == fp) continue
      next.put(row)
      if (next.length() >= 80) break
    }
    prefs(context).edit().putString("inboundFingerprints", next.toString()).apply()
  }

  fun seenInboundRecently(context: Context, from: String, body: String, windowMs: Long = 120_000L): Boolean {
    val fp = RcsNotificationParser.fingerprint(from, body)
    val now = System.currentTimeMillis()
    val arr = inboundFingerprints(context)
    for (i in 0 until arr.length()) {
      val row = arr.optJSONObject(i) ?: continue
      if (row.optString("fp") == fp && RcsNotificationParser.isDuplicate(row.optLong("at"), now, windowMs)) return true
    }
    return false
  }

  fun seenInboundEver(context: Context, from: String, body: String): Boolean {
    val fp = RcsNotificationParser.fingerprint(from, body)
    val arr = inboundFingerprints(context)
    for (i in 0 until arr.length()) {
      val row = arr.optJSONObject(i) ?: continue
      if (row.optString("fp") == fp) return true
    }
    return false
  }

  private fun inboundFingerprints(context: Context): org.json.JSONArray {
    return try {
      org.json.JSONArray(prefs(context).getString("inboundFingerprints", "[]"))
    } catch (_: Exception) {
      org.json.JSONArray()
    }
  }

  fun lastHistorySyncAt(context: Context): Long = prefs(context).getLong("historySyncAt", 0L)

  fun noteHistorySync(context: Context) {
    prefs(context).edit().putLong("historySyncAt", System.currentTimeMillis()).apply()
  }

  fun setPermissionReport(context: Context, json: String) {
    prefs(context).edit().putString("permReport", json.take(800)).commit()
  }

  fun permissionReport(context: Context): String = prefs(context).getString("permReport", "").orEmpty()

  fun clearHeartbeat(context: Context) {
    prefs(context).edit()
      .putBoolean("hbOk", false)
      .putInt("hbHttp", 0)
      .putString("hbError", "")
      .putLong("hbAt", 0L)
      .commit()
  }

  fun noteHeartbeat(context: Context, ok: Boolean, http: Int, error: String?) {
    prefs(context).edit()
      .putBoolean("hbOk", ok)
      .putInt("hbHttp", http)
      .putString("hbError", error?.take(300) ?: "")
      .putLong("hbAt", System.currentTimeMillis())
      .commit()
  }

  fun noteTest(context: Context, result: String, error: String) {
    prefs(context).edit()
      .putString("testResult", result)
      .putString("testError", error.take(300))
      .putLong("testAt", System.currentTimeMillis())
      .commit()
  }

  fun lastTestResult(context: Context): String = prefs(context).getString("testResult", "").orEmpty()

  fun drainInbound(context: Context): JSONArray {
    val p = prefs(context)
    val arr = try {
      org.json.JSONArray(p.getString("inboundQueue", "[]"))
    } catch (_: Exception) {
      org.json.JSONArray()
    }
    p.edit().putString("inboundQueue", "[]").apply()
    return arr
  }
}
