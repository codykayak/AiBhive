package com.aibhive.leadagent

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

object AutomationAlarms {
  private const val ACTION_DAILY = "com.aibhive.leadagent.DAILY_WAKE"
  private const val ACTION_WATCHDOG = "com.aibhive.leadagent.WATCHDOG"
  private const val ACTION_SOON = "com.aibhive.leadagent.RESTART_SOON"

  fun scheduleAll(context: Context) {
    scheduleDaily(context)
    scheduleWatchdog(context)
  }

  fun scheduleDaily(context: Context) {
    val trigger = System.currentTimeMillis() + AutomationClock.millisUntil(AutomationClock.WAKE_HOUR, 0)
    schedule(context, ACTION_DAILY, 1001, trigger)
  }

  fun scheduleWatchdog(context: Context) {
    schedule(context, ACTION_WATCHDOG, 1002, System.currentTimeMillis() + 15 * 60 * 1000)
  }

  fun scheduleSoon(context: Context, delayMs: Long) {
    schedule(context, ACTION_SOON, 1003, System.currentTimeMillis() + delayMs)
  }

  fun scheduleAutoReply(context: Context, triggerAtMillis: Long) {
    schedule(context, "com.aibhive.leadagent.AUTO_REPLY", 1004, triggerAtMillis)
  }

  private fun schedule(context: Context, action: String, request: Int, triggerAtMillis: Long) {
    try {
      val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
      val intent = Intent(context, AutomationAlarmReceiver::class.java).setAction(action)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val pi = PendingIntent.getBroadcast(context, request, intent, flags)
      val canExact = if (Build.VERSION.SDK_INT >= 31) am.canScheduleExactAlarms() else true
      if (canExact) {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
      } else {
        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMillis, pi)
      }
    } catch (_: Exception) {
      /* exact-alarm denial must not crash boot */
    }
  }
}

class AutomationAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (!LeadAgentApi.hasSmsPermission(context)) return
    val pending = goAsync()
    val app = context.applicationContext
    Thread {
      try {
        if (intent?.action == "com.aibhive.leadagent.AUTO_REPLY") {
          LeadAgentApi.flushDueAutoReplies(app)
        }
        AutomationKeepAliveService.start(app)
        AutomationAlarms.scheduleAll(app)
      } finally {
        pending.finish()
      }
    }.start()
  }
}

class AutomationBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    if (!LeadAgentApi.hasSmsPermission(context)) return
    AutomationKeepAliveService.start(context)
    AutomationAlarms.scheduleAll(context)
  }
}
