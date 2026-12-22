package com.aibhive.leadagent

import android.content.Context
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.ReactApplicationContext

/** Shared SMS / RCS / history ingest with fingerprint dedup. */
object InboundCapture {
  fun ingest(
    context: Context,
    from: String,
    body: String,
    mediaOnly: Boolean = false,
    isGroup: Boolean = false,
    historical: Boolean = false,
    channel: String = "sms",
  ): Boolean {
    val app = context.applicationContext
    if (from.isBlank() || (body.isBlank() && !mediaOnly)) return true
    if (!historical && LeadAgentStore.seenInboundRecently(app, from, body)) {
      LeadAgentStore.log(app, "inbound dedup $channel")
      return true
    }
    LeadAgentStore.rememberInbound(app, from, body)
    var handled = false
    try {
      handled = LeadAgentApi.forwardInbound(
        app,
        from,
        body,
        mediaOnly = mediaOnly,
        isGroup = isGroup,
        historical = historical,
        channel = channel,
      )
      if (!handled) AutomationKeepAliveService.start(app)
    } catch (_: Exception) {
      LeadAgentStore.enqueueInbound(app, from, body, historical = historical, channel = channel)
    }
    if (!historical) {
      synchronized(SmsReceiver.pendingLock) {
        SmsReceiver.pendingInbound.add(
          mapOf("from" to from, "body" to body, "at" to System.currentTimeMillis(), "handled" to handled),
        )
        while (SmsReceiver.pendingInbound.size > 40) SmsReceiver.pendingInbound.removeAt(0)
      }
      val reactApp = app as? ReactApplication
      val reactCtx = reactApp?.reactNativeHost?.reactInstanceManager?.currentReactContext as? ReactApplicationContext
      if (reactCtx != null) {
        LeadAgentSmsModule.emitInbound(reactCtx, from, body, handled)
      }
    }
    return handled
  }
}
