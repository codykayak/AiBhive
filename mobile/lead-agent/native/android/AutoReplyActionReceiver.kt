package com.aibhive.leadagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class AutoReplyActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != APPROVE) return
    val id = intent.getStringExtra(EXTRA_ID).orEmpty()
    if (id.isBlank()) return
    val pending = goAsync()
    val app = context.applicationContext
    Thread {
      try {
        LeadAgentApi.approveDraft(app, id)
        AutomationKeepAliveService.start(app)
      } catch (e: Exception) {
        LeadAgentStore.log(app, "approve failed")
      } finally {
        pending.finish()
      }
    }.start()
  }

  companion object {
    const val APPROVE = "com.aibhive.leadagent.APPROVE_DRAFT"
    const val EXTRA_ID = "draftId"
  }
}
