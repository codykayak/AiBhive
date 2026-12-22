package com.aibhive.leadagent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Telephony
import org.json.JSONArray

/** Backfill missed SMS replies from contacted leads. Never auto-replies to historical rows. */
object SmsHistorySync {
  private const val LOOKBACK_MS = 30L * 24 * 60 * 60 * 1000
  private const val MIN_GAP_MS = 10L * 60 * 1000

  fun maybeBackfill(context: Context, force: Boolean = false): Int {
    val app = context.applicationContext
    if (app.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return 0
    val last = LeadAgentStore.lastHistorySyncAt(app)
    if (!force && last > 0 && System.currentTimeMillis() - last < MIN_GAP_MS) return 0
    return sync(app)
  }

  fun sync(context: Context): Int {
    val app = context.applicationContext
    if (app.checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) return 0
    val leadPhones = leadPhoneKeys(app)
    if (leadPhones.isEmpty()) {
      LeadAgentStore.noteHistorySync(app)
      return 0
    }
    val cutoff = System.currentTimeMillis() - LOOKBACK_MS
    var synced = 0
    try {
      app.contentResolver.query(
        Telephony.Sms.Inbox.CONTENT_URI,
        arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
        "${Telephony.Sms.DATE}>=?",
        arrayOf(cutoff.toString()),
        "${Telephony.Sms.DATE} DESC",
      )?.use { cursor ->
        val addrIdx = cursor.getColumnIndex(Telephony.Sms.ADDRESS)
        val bodyIdx = cursor.getColumnIndex(Telephony.Sms.BODY)
        while (cursor.moveToNext()) {
          val from = cursor.getString(addrIdx).orEmpty()
          val body = cursor.getString(bodyIdx).orEmpty()
          val key = RcsNotificationParser.phoneKey(from)
          if (key.isEmpty() || !leadPhones.contains(key) || body.isBlank()) continue
          if (LeadAgentStore.seenInboundEver(app, from, body)) continue
          InboundCapture.ingest(app, from, body, historical = true, channel = "sms_history")
          synced += 1
          if (synced >= 40) break
        }
      }
    } catch (e: Exception) {
      LeadAgentStore.log(app, "sms history failed: ${e.javaClass.simpleName}")
    }
    LeadAgentStore.noteHistorySync(app)
    LeadAgentStore.log(app, "sms history synced $synced")
    return synced
  }

  private fun leadPhoneKeys(context: Context): Set<String> {
    val out = mutableSetOf<String>()
    val leads = LeadAgentStore.readLeads(context)
    for (i in 0 until leads.length()) {
      val row = leads.optJSONObject(i) ?: continue
      RcsNotificationParser.phoneKey(row.optString("phone")).takeIf { it.isNotEmpty() }?.let { out.add(it) }
      val phones = row.optJSONArray("phones") ?: JSONArray()
      for (j in 0 until phones.length()) {
        RcsNotificationParser.phoneKey(phones.optString(j)).takeIf { it.isNotEmpty() }?.let { out.add(it) }
      }
    }
    return out
  }
}
