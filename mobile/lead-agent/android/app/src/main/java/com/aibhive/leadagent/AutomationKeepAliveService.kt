package com.aibhive.leadagent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/**
 * Foreground service that runs the MacroREI SMS queue without a visible activity.
 * specialUse is allowed to start from BOOT_COMPLETED on Android 14 and 15
 * (dataSync is not, once the app targets Android 15).
 */
class AutomationKeepAliveService : Service() {
  @Volatile private var stopLoop = false
  @Volatile private var wake = false
  @Volatile private var allowRestart = true
  private var worker: Thread? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!LeadAgentApi.hasSmsPermission(this)) {
      allowRestart = false
      running = false
      stopSelf()
      return START_NOT_STICKY
    }
    var foregroundError = ""
    val foregroundOk = try {
      ensureChannel()
      startInForeground(statusLine())
      true
    } catch (e: Exception) {
      foregroundError = "${e.javaClass.simpleName}: ${e.message}"
      LeadAgentStore.log(this, "foreground failed: $foregroundError")
      false
    }
    if (!foregroundOk) {
      allowRestart = true
      running = false
      Thread {
        try {
          LeadAgentApi.heartbeat(this)
        } catch (e: Exception) {
          LeadAgentStore.log(this, "heartbeat after foreground failure: ${e.message}")
        }
        AutomationAlarms.scheduleSoon(this, 60_000)
        stopSelf()
      }.start()
      return START_NOT_STICKY
    }
    allowRestart = true
    running = true
    AutomationAlarms.scheduleAll(this)
    wake = true
    synchronized(this) {
      if (worker?.isAlive != true) {
        stopLoop = false
        LeadAgentStore.clearHeartbeat(this)
        worker = Thread({ loop() }, "lead-agent-queue").also { it.start() }
      } else {
        worker?.interrupt()
      }
    }
    return START_STICKY
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    AutomationAlarms.scheduleSoon(this, 5_000)
    super.onTaskRemoved(rootIntent)
  }

  override fun onDestroy() {
    running = false
    stopLoop = true
    worker?.interrupt()
    if (allowRestart && LeadAgentApi.hasSmsPermission(this)) {
      AutomationAlarms.scheduleSoon(this, 15_000)
    }
    super.onDestroy()
  }

  private fun loop() {
    var lastSync = 0L
    while (!stopLoop) {
      try {
        LeadAgentApi.flushDueAutoReplies(this)
        val beat = LeadAgentApi.heartbeat(this)
        val action = LeadAgentApi.applyCommand(this, beat)
        if (action == "test") {
          val result = LeadAgentStore.lastTestResult(this)
          show(if (result == "sent") "Test text sent" else "Test text failed")
          continue
        }
        if (System.currentTimeMillis() - lastSync > 15 * 60 * 1000) {
          LeadAgentApi.refreshCache(this)
          LeadAgentApi.flushInbound(this)
          SmsHistorySync.maybeBackfill(this)
          lastSync = System.currentTimeMillis()
        }
        if (!LeadAgentStore.isEnabled(this)) {
          show("Paused by operator")
          park(60_000)
          continue
        }
        val sent = LeadAgentStore.sentToday(this)
        val limit = beat.dailyLimit.coerceAtLeast(0)
        val target = LeadAgentStore.targetForToday(this, limit)
        if (limit > 0 && sent >= limit) {
          show("Daily cap reached · $sent/$target")
          park(AutomationClock.millisUntil(AutomationClock.WAKE_HOUR, 0).coerceAtMost(15 * 60 * 1000))
          continue
        }
        val decision = AutomationClock.decide(
          sentAlready = sent,
          target = target,
          startHour = beat.startHour,
          endHour = beat.endHour,
          lastSendAtMillis = LeadAgentStore.lastSendAtMillis(this),
          minDelayMin = beat.minDelay,
          maxDelayMin = beat.maxDelay,
          nextEligibleAt = LeadAgentStore.nextEligibleAt(this),
          startHourWeekend = beat.startHourWeekend,
          abTestMode = beat.abTestMode,
        )
        if (!decision.send) {
          show("${decision.reason} · $sent/$target today")
          park(decision.waitMs.coerceAtMost(15 * 60 * 1000))
          continue
        }
        show("Sending · $sent/$target today")
        val sentOk = try {
          LeadAgentApi.sendNext(this)
        } catch (e: Exception) {
          LeadAgentStore.log(this, "send failed")
          false
        }
        val after = LeadAgentStore.sentToday(this)
        val nextAt = System.currentTimeMillis() + if (sentOk) decision.waitMs else 5 * 60_000L
        LeadAgentStore.setNextEligible(this, nextAt)
        show(if (sentOk) "Sent $after/$target today" else "Waiting · $after/$target today")
        if (action == "restart") continue
        park(decision.waitMs.coerceAtLeast(60_000))
      } catch (_: InterruptedException) {
        // alarm or remote restart
      } catch (e: Exception) {
        if (e is java.io.InterruptedIOException) continue
        LeadAgentStore.log(this, "loop error: ${e.javaClass.simpleName}: ${e.message}")
        park(60_000)
      }
    }
  }

  private fun park(totalMs: Long) {
    var left = totalMs.coerceAtLeast(0)
    while (left > 0 && !stopLoop) {
      if (wake) {
        wake = false
        return
      }
      val slice = minOf(left, 60_000L)
      try {
        Thread.sleep(slice)
      } catch (_: InterruptedException) {
        return
      }
      left -= slice
      try {
        LeadAgentApi.flushDueAutoReplies(this)
        val beat = LeadAgentApi.heartbeat(this)
        val action = LeadAgentApi.applyCommand(this, beat)
        if (action == "restart" || action == "start" || action == "stop" || action == "test") return
      } catch (_: Exception) {
        /* keep waiting */
      }
    }
  }

  private fun statusLine(): String {
    val sent = LeadAgentStore.sentToday(this)
    return if (LeadAgentStore.isEnabled(this)) "MacroREI outreach · $sent sent today" else "MacroREI outreach paused"
  }

  private fun show(text: String) {
    val nm = getSystemService(NotificationManager::class.java) ?: return
    nm.notify(NOTIF_ID, buildNotification(text))
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(NotificationManager::class.java) ?: return
    val channel = NotificationChannel(CHANNEL_ID, "MacroREI outreach", NotificationManager.IMPORTANCE_LOW)
    channel.description = "Keeps lead texts running without opening the app"
    channel.setShowBadge(false)
    nm.createNotificationChannel(channel)
  }

  private fun buildNotification(text: String): Notification {
    val launch = PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    return builder
      .setSmallIcon(R.drawable.ic_stat_lead)
      .setContentTitle("MacroREI outreach")
      .setContentText(text)
      .setOngoing(true)
      .setContentIntent(launch)
      .build()
  }

  private fun startInForeground(text: String) {
    val notification = buildNotification(text)
    if (Build.VERSION.SDK_INT >= 34) {
      startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
    } else {
      startForeground(NOTIF_ID, notification)
    }
  }

  companion object {
    private const val NOTIF_ID = 41041
    private const val CHANNEL_ID = "lead_agent_outreach"

    @Volatile
    private var running = false

    fun isRunning(): Boolean = running

    fun start(context: Context) {
      val app = context.applicationContext
      if (!LeadAgentApi.hasSmsPermission(app)) return
      if (running) {
        try {
          app.startService(Intent(app, AutomationKeepAliveService::class.java))
        } catch (e: Exception) {
          LeadAgentStore.log(app, "service wake failed: ${e.javaClass.simpleName}: ${e.message}")
        }
        return
      }
      try {
        val intent = Intent(app, AutomationKeepAliveService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          app.startForegroundService(intent)
        } else {
          app.startService(intent)
        }
      } catch (e: Exception) {
        LeadAgentStore.log(app, "service start failed: ${e.javaClass.simpleName}: ${e.message}")
        AutomationAlarms.scheduleSoon(app, 60_000)
      }
    }
  }
}
