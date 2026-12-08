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

  fun businessId(context: Context): String {
    return prefs(context).getString("businessId", DEFAULT_BUSINESS)?.ifBlank { DEFAULT_BUSINESS } ?: DEFAULT_BUSINESS
  }

  fun isEnabled(context: Context): Boolean {
    return prefs(context).getString("enabled", "1") != "0"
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

  fun targetForToday(context: Context, limit: Int): Int {
    val p = prefs(context)
    val day = dayKey()
    if (p.getString("targetDay", "") == day && p.contains("target")) {
      return p.getInt("target", 0)
    }
    val cap = limit.coerceAtLeast(0)
    val pick = if (cap == 0) 0 else (5 + kotlin.random.Random.nextInt(11)).coerceAtMost(cap)
    p.edit().putString("targetDay", day).putInt("target", pick).apply()
    return pick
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

  fun enqueueInbound(context: Context, from: String, body: String) {
    val p = prefs(context)
    val arr = try {
      org.json.JSONArray(p.getString("inboundQueue", "[]"))
    } catch (_: Exception) {
      org.json.JSONArray()
    }
    arr.put(org.json.JSONObject().put("from", from).put("body", body).put("at", System.currentTimeMillis()))
    while (arr.length() > 20) arr.remove(0)
    p.edit().putString("inboundQueue", arr.toString()).apply()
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
