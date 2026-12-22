package com.aibhive.leadagent

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class LeadAgentKeepAliveModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {
  override fun getName() = "LeadAgentKeepAlive"

  @ReactMethod
  fun configure(apiBase: String?, secret: String?, uid: String?, businessId: String?) {
    val edit = LeadAgentStore.prefs(reactContext).edit()
    if (!apiBase.isNullOrBlank()) edit.putString("apiBase", apiBase.trim().trimEnd('/'))
    if (!secret.isNullOrBlank()) edit.putString("secret", secret.trim())
    if (!uid.isNullOrBlank()) edit.putString("uid", uid.trim())
    if (!businessId.isNullOrBlank()) edit.putString("businessId", businessId.trim())
    edit.apply()
  }

  @ReactMethod
  fun cacheLeads(json: String?) {
    if (json.isNullOrBlank()) return
    LeadAgentStore.writeText(LeadAgentStore.leadsFile(reactContext), json)
  }

  @ReactMethod
  fun setPermissionReport(json: String?) {
    if (json.isNullOrBlank()) return
    LeadAgentStore.setPermissionReport(reactContext, json)
  }

  @ReactMethod
  fun cacheBusiness(json: String?) {
    if (json.isNullOrBlank()) return
    LeadAgentStore.writeText(LeadAgentStore.businessFile(reactContext), json)
  }

  @ReactMethod
  fun start(promise: Promise) {
    try {
      LeadAgentStore.clearLegacyDailyTarget(reactContext)
      LeadAgentStore.setNextEligible(reactContext, 0L)
      LeadAgentStore.setOnboarded(reactContext)
      LeadAgentStore.setEnabled(reactContext, true)
      AutomationKeepAliveService.start(reactContext)
      AutomationAlarms.scheduleAll(reactContext)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("KEEPALIVE_START", e.message, e)
    }
  }

  @ReactMethod
  fun sendOneOutbound(promise: Promise) {
    try {
      val detail = LeadAgentApi.sendNextDetail(reactContext)
      val map = Arguments.createMap()
      map.putBoolean("ok", detail.optBoolean("ok"))
      map.putString("reason", detail.optString("reason"))
      map.putInt("http", detail.optInt("http"))
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("OUTBOUND_SEND", e.message, e)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) {
    LeadAgentStore.setEnabled(reactContext, false)
    AutomationKeepAliveService.start(reactContext)
    promise.resolve(true)
  }

  @ReactMethod
  fun getStatus(promise: Promise) {
    val map = Arguments.createMap()
    map.putBoolean("enabled", LeadAgentStore.isEnabled(reactContext))
    map.putInt("sentToday", LeadAgentStore.sentToday(reactContext))
    map.putInt("target", LeadAgentStore.cachedDailyLimit(reactContext))
    map.putString("dayKey", LeadAgentStore.dayKey())
    map.putString("log", LeadAgentStore.prefs(reactContext).getString("log", ""))
    map.putString("appVersion", BuildConfig.VERSION_NAME)
    map.putBoolean("smsGranted", LeadAgentApi.hasSmsPermission(reactContext))
    val prefs = LeadAgentStore.prefs(reactContext)
    val last = LeadAgentStore.lastSendAtMillis(reactContext)
    if (last > 0) map.putDouble("lastSendAt", last.toDouble())
    map.putBoolean("lastHeartbeatOk", prefs.getBoolean("hbOk", false))
    map.putInt("lastHeartbeatHttp", prefs.getInt("hbHttp", 0))
    map.putString("lastHeartbeatError", prefs.getString("hbError", "") ?: "")
    val hbAt = prefs.getLong("hbAt", 0L)
    if (hbAt > 0) map.putDouble("lastHeartbeatAt", hbAt.toDouble())
    map.putString("lastTestResult", prefs.getString("testResult", "") ?: "")
    map.putString("lastTestError", prefs.getString("testError", "") ?: "")
    promise.resolve(map)
  }

  @ReactMethod
  fun isIgnoringBatteryOptimizations(promise: Promise) {
    val pm = reactContext.getSystemService(PowerManager::class.java)
    promise.resolve(pm?.isIgnoringBatteryOptimizations(reactContext.packageName) == true)
  }

  @ReactMethod
  fun canScheduleExactAlarms(promise: Promise) {
    if (Build.VERSION.SDK_INT < 31) {
      promise.resolve(true)
      return
    }
    val am = reactContext.getSystemService(android.app.AlarmManager::class.java)
    promise.resolve(am?.canScheduleExactAlarms() == true)
  }

  @ReactMethod
  fun openBatterySettings() {
    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
      data = Uri.parse("package:${reactContext.packageName}")
    }
    launch(intent)
  }

  @ReactMethod
  fun openExactAlarmSettings() {
    if (Build.VERSION.SDK_INT < 31) return
    val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
      data = Uri.parse("package:${reactContext.packageName}")
    }
    launch(intent)
  }

  @ReactMethod
  fun openAppSettings() {
    val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
      data = Uri.parse("package:${reactContext.packageName}")
    }
    launch(intent)
  }

  @ReactMethod
  fun notificationListenerEnabled(promise: Promise) {
    promise.resolve(LeadAgentApi.notificationListenerEnabled(reactContext))
  }

  @ReactMethod
  fun openNotificationListenerSettings() {
    launch(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
  }

  @ReactMethod
  fun permissionSnapshot(promise: Promise) {
    val live = LeadAgentApi.livePermissionReport(reactContext)
    val map = Arguments.createMap()
    val keys = live.keys()
    while (keys.hasNext()) {
      val key = keys.next()
      map.putString(key, live.optString(key))
    }
    promise.resolve(map)
  }

  @ReactMethod
  fun syncSmsHistory(promise: Promise) {
    Thread {
      try {
        val n = SmsHistorySync.sync(reactContext)
        promise.resolve(n)
      } catch (e: Exception) {
        promise.reject("SMS_HISTORY", e.message, e)
      }
    }.start()
  }

  private fun launch(intent: Intent) {
    try {
      val activity = reactContext.currentActivity
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        reactContext.startActivity(intent)
      }
    } catch (e: Exception) {
      LeadAgentStore.log(reactContext, "settings open failed: ${e.javaClass.simpleName}: ${e.message}")
    }
  }
}
