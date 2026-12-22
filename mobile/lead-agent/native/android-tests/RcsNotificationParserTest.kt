package com.aibhive.leadagent

private var failures = 0

private fun check(name: String, ok: Boolean) {
  println((if (ok) "ok   " else "FAIL ") + name)
  if (!ok) failures++
}

fun main() {
  val rcs = RcsNotificationParser.parse(
    packageName = "com.google.android.apps.messaging",
    ownPackage = "com.aibhive.leadagent",
    title = "(541) 521-7353",
    text = "We own and we are not.",
    bigText = null,
    conversationTitle = null,
    lastMessageSender = "(541) 521-7353",
    lastMessageText = "We own and we are not.",
    isGroupConversation = false,
    isGroupSummary = false,
    isOngoing = false,
  )
  check("rcs google messages parsed", !rcs.ignore && rcs.body == "We own and we are not.")
  check("rcs phone hint", RcsNotificationParser.looksLikePhone(rcs.fromHint) == "5415217353")

  val samsung = RcsNotificationParser.parse(
    packageName = "com.samsung.android.messaging",
    ownPackage = "com.aibhive.leadagent",
    title = "Melissa Christensen",
    text = "Yes",
    bigText = null,
    conversationTitle = "Melissa Christensen",
    lastMessageSender = "Melissa Christensen",
    lastMessageText = "Yes",
    isGroupConversation = false,
    isGroupSummary = false,
    isOngoing = false,
  )
  check("samsung contact title kept", !samsung.ignore && samsung.fromHint == "Melissa Christensen")

  val outgoing = RcsNotificationParser.parse(
    packageName = "com.google.android.apps.messaging",
    ownPackage = "com.aibhive.leadagent",
    title = "Doug",
    text = "OK thank you",
    bigText = null,
    conversationTitle = null,
    lastMessageSender = "You",
    lastMessageText = "OK thank you",
    isGroupConversation = false,
    isGroupSummary = false,
    isOngoing = false,
  )
  check("outgoing ignored", outgoing.ignore && outgoing.reason == "outgoing")

  val summary = RcsNotificationParser.parse(
    packageName = "com.google.android.apps.messaging",
    ownPackage = "com.aibhive.leadagent",
    title = "Messages",
    text = "2 new messages",
    bigText = null,
    conversationTitle = null,
    lastMessageSender = null,
    lastMessageText = null,
    isGroupConversation = false,
    isGroupSummary = true,
    isOngoing = false,
  )
  check("summary ignored", summary.ignore)

  val otherApp = RcsNotificationParser.parse(
    packageName = "com.whatsapp",
    ownPackage = "com.aibhive.leadagent",
    title = "Pat",
    text = "hello",
    bigText = null,
    conversationTitle = null,
    lastMessageSender = "Pat",
    lastMessageText = "hello",
    isGroupConversation = false,
    isGroupSummary = false,
    isOngoing = false,
  )
  check("non-messaging ignored", otherApp.ignore)

  val fp = RcsNotificationParser.fingerprint("+15415217353", "We own and we are not.")
  val fp2 = RcsNotificationParser.fingerprint("(541) 521-7353", "We own and we are not.")
  check("sms and rcs fingerprints match", fp == fp2)
  check("dedup window", RcsNotificationParser.isDuplicate(1_000L, 30_000L))
  check("dedup expires", !RcsNotificationParser.isDuplicate(1_000L, 200_000L))

  if (failures > 0) {
    kotlin.system.exitProcess(1)
  }
}
