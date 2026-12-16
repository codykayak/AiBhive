package com.aibhive.leadagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.telephony.SmsMessage
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.ReactApplicationContext

class SmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != "android.provider.Telephony.SMS_RECEIVED") return
    val bundle: Bundle = intent.extras ?: return
    val pdus = bundle.get("pdus") as? Array<*> ?: return
    val format = bundle.getString("format")
    val sb = StringBuilder()
    var from = ""
    for (pdu in pdus) {
      val msg = SmsMessage.createFromPdu(pdu as ByteArray, format)
      from = msg.originatingAddress ?: from
      sb.append(msg.messageBody ?: "")
    }
    val body = sb.toString()
    val addresses = mutableSetOf<String>()
    for (pdu in pdus) {
      val msg = SmsMessage.createFromPdu(pdu as ByteArray, format)
      val addr = msg.originatingAddress
      if (!addr.isNullOrBlank()) addresses.add(addr)
    }
    val isGroup = addresses.size > 1
    val mediaOnly = body.isBlank()
    val pendingResult = goAsync()
    val appContext = context.applicationContext
    Thread {
      var handled = false
      try {
        handled = LeadAgentApi.forwardInbound(appContext, from, body, mediaOnly = mediaOnly, isGroup = isGroup)
        if (!handled) AutomationKeepAliveService.start(appContext)
      } catch (_: Exception) {
        LeadAgentStore.enqueueInbound(appContext, from, body)
      } finally {
        synchronized(pending) {
          pending.add(mapOf("from" to from, "body" to body, "at" to System.currentTimeMillis(), "handled" to handled))
          while (pending.size > 40) pending.removeAt(0)
        }
        val app = appContext as? ReactApplication
        val reactCtx = app?.reactNativeHost?.reactInstanceManager?.currentReactContext as? ReactApplicationContext
        if (reactCtx != null) {
          LeadAgentSmsModule.emitInbound(reactCtx, from, body, handled)
        }
        pendingResult.finish()
      }
    }.start()
  }

  companion object {
    private val pending = mutableListOf<Map<String, Any>>()

    @JvmStatic
    fun drainPending(): List<Map<String, Any>> {
      synchronized(pending) {
        val copy = pending.toList()
        pending.clear()
        return copy
      }
    }
  }
}
