package com.aibhive.leadagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build

object AutoReplyNotifier {
  private const val CHANNEL_ID = "lead_agent_replies"

  fun showNotice(context: Context, title: String, body: String) {
    if (title.isBlank() && body.isBlank()) return
    val nm = context.getSystemService(NotificationManager::class.java) ?: return
    ensureChannel(nm)
    val launch = PendingIntent.getActivity(
      context,
      0,
      Intent(context, MainActivity::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    nm.notify(
      (title + body).hashCode(),
      builder(context, title.ifBlank { "MacroREI" }, body)
        .setContentIntent(launch)
        .setAutoCancel(true)
        .build(),
    )
  }

  fun showDraft(context: Context, id: String, to: String, body: String) {
    if (id.isBlank() || body.isBlank()) return
    val nm = context.getSystemService(NotificationManager::class.java) ?: return
    ensureChannel(nm)
    val approve = Intent(context, AutoReplyActionReceiver::class.java).apply {
      action = AutoReplyActionReceiver.APPROVE
      putExtra(AutoReplyActionReceiver.EXTRA_ID, id)
    }
    val approvePi = PendingIntent.getBroadcast(
      context,
      id.hashCode(),
      approve,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val edit = Intent(context, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      data = Uri.parse("leadagent:///draft/$id")
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val editPi = PendingIntent.getActivity(
      context,
      id.hashCode() + 1,
      edit,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    nm.notify(
      id.hashCode(),
      builder(context, "Approve reply to $to", body.take(160))
        .setContentIntent(editPi)
        .setAutoCancel(true)
        .addAction(android.R.drawable.ic_menu_send, "Approve", approvePi)
        .addAction(android.R.drawable.ic_menu_edit, "Edit", editPi)
        .build(),
    )
  }

  private fun ensureChannel(nm: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val channel = NotificationChannel(CHANNEL_ID, "MacroREI replies", NotificationManager.IMPORTANCE_HIGH)
    channel.description = "Hot leads, interview times, and replies waiting for approval"
    nm.createNotificationChannel(channel)
  }

  private fun builder(context: Context, title: String, text: String): Notification.Builder {
    val b = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(context, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
    return b.setSmallIcon(R.drawable.ic_stat_lead).setContentTitle(title).setContentText(text)
  }
}
