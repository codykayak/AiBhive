package com.aibhive.leadagent

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import org.json.JSONObject

/** React Native bridge for Tracerfy. The API key is saved only through [setApiKey]. */
class TracerfyModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {
  override fun getName() = "Tracerfy"

  @ReactMethod
  fun setApiKey(key: String?, promise: Promise) {
    val normalized = TracerfyApi.normalizeKey(key)
    if (normalized.isBlank() || normalized.any { it.isWhitespace() } || normalized.length > 400) {
      promise.reject("TRACERFY_NO_KEY", "Paste the Tracerfy API key from your account settings.")
      return
    }
    try {
      LeadAgentStore.setTracerfyKey(ctx, normalized)
      promise.resolve(JSONObject().put("ok", true).toString())
    } catch (e: Exception) {
      promise.reject("TRACERFY_KEY_SAVE", e.message, e)
    }
  }

  @ReactMethod
  fun hasApiKey(promise: Promise) {
    promise.resolve(LeadAgentStore.tracerfyKey(ctx).isNotBlank())
  }

  @ReactMethod
  fun testKey(promise: Promise) {
    try {
      promise.resolve(TracerfyApi.ping(ctx).toString())
    } catch (e: Exception) {
      promise.reject("TRACERFY_TEST", e.message, e)
    }
  }

  @ReactMethod
  fun runBatch(recordsJson: String?, promise: Promise) {
    try {
      TracerfyApi.onProgress = { chunk, chunks, rows, status ->
        emitProgress(chunk, chunks, rows, status)
      }
      promise.resolve(TracerfyApi.runBatch(ctx, recordsJson.orEmpty()).toString())
    } catch (e: Exception) {
      promise.reject("TRACERFY_BATCH", e.message, e)
    } finally {
      TracerfyApi.onProgress = null
    }
  }

  @ReactMethod
  fun getResults(queueIdsJson: String?, promise: Promise) {
    try {
      promise.resolve(TracerfyApi.getResults(ctx, queueIdsJson).toString())
    } catch (e: Exception) {
      promise.reject("TRACERFY_RESULTS", e.message, e)
    }
  }

  @ReactMethod
  fun addListener(eventName: String) {
    // Required so NativeEventEmitter can subscribe to TracerfyBatchProgress.
  }

  @ReactMethod
  fun removeListeners(count: Int) {
  }

  private fun emitProgress(chunk: Int, chunks: Int, rows: Int, status: String) {
    if (!ctx.hasActiveReactInstance()) return
    val map = Arguments.createMap()
    map.putInt("chunk", chunk)
    map.putInt("chunks", chunks)
    map.putInt("rows", rows)
    map.putString("status", status)
    ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("TracerfyBatchProgress", map)
  }
}
