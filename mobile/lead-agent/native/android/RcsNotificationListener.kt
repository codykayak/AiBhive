package com.aibhive.leadagent

import android.app.Notification
import android.os.Bundle
import android.provider.ContactsContract
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray

class RcsNotificationListener : NotificationListenerService() {
  override fun onNotificationPosted(sbn: StatusBarNotification?) {
    if (sbn == null) return
    val extras = sbn.notification?.extras ?: Bundle()
    val parsed = RcsNotificationParser.parse(
      packageName = sbn.packageName,
      ownPackage = packageName,
      title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString(),
      text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString(),
      bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString(),
      conversationTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString(),
      lastMessageSender = lastMessagingSender(extras),
      lastMessageText = lastMessagingText(extras),
      isGroupConversation = extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false),
      isGroupSummary = sbn.notification.flags and Notification.FLAG_GROUP_SUMMARY != 0,
      isOngoing = sbn.isOngoing,
    )
    if (parsed.ignore) return
    val app = applicationContext
    Thread {
      val phone = resolvePhone(app, parsed.fromHint)
      if (phone.isBlank()) {
        LeadAgentStore.log(app, "rcs unresolved ${parsed.fromHint.take(40)}")
        return@Thread
      }
      InboundCapture.ingest(app, phone, parsed.body, channel = "rcs")
    }.start()
  }

  companion object {
    fun lastMessagingText(extras: Bundle): String {
      val messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES) ?: return ""
      val last = messages.lastOrNull() as? Bundle ?: return ""
      return last.getCharSequence("text")?.toString().orEmpty()
    }

    fun lastMessagingSender(extras: Bundle): String {
      val messages = extras.getParcelableArray(Notification.EXTRA_MESSAGES) ?: return ""
      val last = messages.lastOrNull() as? Bundle ?: return ""
      return last.getCharSequence("sender")?.toString()
        ?: last.getCharSequence("sender_person")?.toString()
        ?: ""
    }

    fun resolvePhone(context: android.content.Context, hint: String): String {
      val fromHint = RcsNotificationParser.looksLikePhone(hint)
      if (fromHint.isNotEmpty()) return fromHint
      lookupContactPhone(context, hint)?.let { return it }
      return lookupLeadPhoneByName(context, hint)
    }

    private fun lookupContactPhone(context: android.content.Context, name: String): String? {
      if (context.checkSelfPermission(android.Manifest.permission.READ_CONTACTS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
        return null
      }
      return try {
        context.contentResolver.query(
          ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
          arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME),
          "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME}=?",
          arrayOf(name),
          null,
        )?.use { cursor ->
          if (cursor.moveToFirst()) RcsNotificationParser.phoneKey(cursor.getString(0)).ifBlank { null } else null
        }
      } catch (_: Exception) {
        null
      }
    }

    private fun lookupLeadPhoneByName(context: android.content.Context, name: String): String {
      val needle = name.trim().lowercase()
      if (needle.length < 3) return ""
      val leads = LeadAgentStore.readLeads(context)
      for (i in 0 until leads.length()) {
        val row = leads.optJSONObject(i) ?: continue
        val leadName = row.optString("name").lowercase()
        if (leadName.isBlank()) continue
        if (leadName.contains(needle) || needle.contains(leadName)) {
          val phone = RcsNotificationParser.phoneKey(row.optString("phone"))
          if (phone.isNotEmpty()) return phone
          val phones = row.optJSONArray("phones") ?: JSONArray()
          if (phones.length() > 0) {
            val first = RcsNotificationParser.phoneKey(phones.optString(0))
            if (first.isNotEmpty()) return first
          }
        }
      }
      return ""
    }
  }
}
