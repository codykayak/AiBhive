package com.aibhive.leadagent

/**
 * Pure helpers for turning a messaging-app notification into an inbound reply.
 * No Android framework types so JVM tests can cover RCS parsing and SMS/RCS dedup.
 */
object RcsNotificationParser {
  val MESSAGING_PACKAGES = setOf(
    "com.google.android.apps.messaging",
    "com.samsung.android.messaging",
    "com.android.mms",
    "com.android.messaging",
    "com.samsung.android.messaging.ui",
  )

  data class Parsed(
    val fromHint: String,
    val body: String,
    val isGroup: Boolean,
    val ignore: Boolean,
    val reason: String,
  )

  fun isMessagingPackage(packageName: String?): Boolean {
    val pkg = packageName?.trim().orEmpty()
    return pkg.isNotEmpty() && MESSAGING_PACKAGES.contains(pkg)
  }

  fun digits(phone: String?): String {
    return phone.orEmpty().filter { it.isDigit() }
  }

  fun phoneKey(phone: String?): String {
    val d = digits(phone)
    return when {
      d.length == 11 && d.startsWith("1") -> d.substring(1)
      d.length == 10 -> d
      else -> ""
    }
  }

  fun looksLikePhone(raw: String?): String {
    val text = raw?.trim().orEmpty()
    if (text.isEmpty()) return ""
    val key = phoneKey(text)
    if (key.isNotEmpty()) return key
    val d = digits(text)
    return if (d.length >= 10) d.takeLast(10) else ""
  }

  fun isOutgoingSender(sender: String?): Boolean {
    val s = sender?.trim()?.lowercase().orEmpty()
    return s == "you" || s == "me" || s == "myself"
  }

  fun fingerprint(from: String?, body: String?): String {
    val key = phoneKey(from).ifBlank { from?.trim()?.lowercase().orEmpty() }
    return key + "|" + body?.trim()?.lowercase()?.take(160).orEmpty()
  }

  fun isDuplicate(seenAt: Long, now: Long, windowMs: Long = 120_000L): Boolean {
    return seenAt > 0L && now - seenAt in 0..windowMs
  }

  fun parse(
    packageName: String?,
    ownPackage: String?,
    title: String?,
    text: String?,
    bigText: String?,
    conversationTitle: String?,
    lastMessageSender: String?,
    lastMessageText: String?,
    isGroupConversation: Boolean,
    isGroupSummary: Boolean,
    isOngoing: Boolean,
  ): Parsed {
    if (!isMessagingPackage(packageName) || packageName == ownPackage) {
      return Parsed("", "", false, true, "not_messaging")
    }
    if (isGroupSummary) return Parsed("", "", false, true, "summary")
    if (isOngoing) return Parsed("", "", false, true, "ongoing")
    if (isGroupConversation) return Parsed("", "", true, true, "group")
    if (isOutgoingSender(lastMessageSender)) return Parsed("", "", false, true, "outgoing")

    val body = listOf(lastMessageText, text, bigText)
      .map { it?.trim().orEmpty() }
      .firstOrNull { it.isNotEmpty() }
      .orEmpty()
    if (body.isEmpty()) return Parsed("", "", false, true, "empty")

    val fromHint = listOf(title, conversationTitle, lastMessageSender)
      .map { it?.trim().orEmpty() }
      .firstOrNull { it.isNotEmpty() }
      .orEmpty()
    if (fromHint.isEmpty()) return Parsed("", body, false, true, "no_sender")
    return Parsed(fromHint, body, false, false, "ok")
  }
}
