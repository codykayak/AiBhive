package com.aibhive.leadagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.telephony.SmsMessage

class SmsReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != "android.provider.Telephony.SMS_RECEIVED") return
    val bundle: Bundle = intent.extras ?: return
    val pdus = bundle.get("pdus") as? Array<*> ?: return
    val format = bundle.getString("format")
    val sb = StringBuilder()
    var from = ""
    val addresses = mutableSetOf<String>()
    for (pdu in pdus) {
      val msg = SmsMessage.createFromPdu(pdu as ByteArray, format)
      from = msg.originatingAddress ?: from
      sb.append(msg.messageBody ?: "")
      val addr = msg.originatingAddress
      if (!addr.isNullOrBlank()) addresses.add(addr)
    }
    val body = sb.toString()
    val isGroup = addresses.size > 1
    val mediaOnly = body.isBlank()
    val pendingResult = goAsync()
    val appContext = context.applicationContext
    Thread {
      try {
        InboundCapture.ingest(appContext, from, body, mediaOnly = mediaOnly, isGroup = isGroup, channel = "sms")
      } finally {
        pendingResult.finish()
      }
    }.start()
  }

  companion object {
    val pendingLock = Any()
    val pendingInbound = mutableListOf<Map<String, Any>>()

    @JvmStatic
    fun drainPending(): List<Map<String, Any>> {
      synchronized(pendingLock) {
        val copy = pendingInbound.toList()
        pendingInbound.clear()
        return copy
      }
    }
  }
}
