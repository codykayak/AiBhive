package com.aibhive.leadagent

import java.util.Calendar

// Plain JVM checks for AutomationClock (no Android deps). Run: bash scripts/test-automation-clock.sh
private var failures = 0

private fun check(name: String, ok: Boolean) {
  println((if (ok) "ok   " else "FAIL ") + name)
  if (!ok) failures++
}

private fun pacific(h: Int, m: Int): Calendar = AutomationClock.now().apply {
  set(2026, Calendar.DECEMBER, 9, h, m, 0) // Wednesday
  set(Calendar.MILLISECOND, 0)
}

fun main() {
  val min = 60_000L
  // Gap after a send stays inside the configured 6-15 min, never hours.
  val gaps = (1..2000).map { AutomationClock.gapAfterSend(6, 15) }
  check("gap >= 6 min", gaps.all { it >= 6 * min })
  check("gap <= 15 min", gaps.all { it <= 15 * min })
  check("gap uses the range", gaps.max() - gaps.min() > 5 * min)
  // Max below 15 is honored (old code forced max to at least 15).
  check("6-8 stays <= 8 min", (1..500).all { AutomationClock.gapAfterSend(6, 8) <= 8 * min })
  // Min floor of 6 min holds.
  check("min floor 6", (1..500).all { AutomationClock.gapAfterSend(2, 4) == 6 * min })

  // 9:16 AM send on a 15 cap: next decision at 9:16 must wait at most 15 min, not ~107.
  val at916 = pacific(9, 16)
  val d = AutomationClock.decide(1, 15, 9, 20, at916.timeInMillis, 6, 15, nowCal = at916)
  check("waits after a send (pacing)", !d.send && d.waitMs <= 15 * min)

  // Stale nextEligible from 1.6.0 (spread over the day) is capped by max spacing since last send.
  val now = pacific(11, 20)
  val last = pacific(11, 3).timeInMillis
  val stale = pacific(12, 50).timeInMillis
  val d2 = AutomationClock.decide(2, 15, 9, 20, last, 6, 15, nextEligibleAt = stale, nowCal = now)
  check("stale wait sends by 11:18", d2.send)

  val now2 = pacific(11, 10)
  val d3 = AutomationClock.decide(2, 15, 9, 20, last, 6, 15, nextEligibleAt = stale, nowCal = now2)
  check("stale wait capped to 8 min", !d3.send && d3.waitMs == 8 * min)

  // Daily cap: the target is the cap itself.
  val d4 = AutomationClock.decide(15, 15, 9, 20, last, 6, 15, nowCal = pacific(14, 0))
  check("stops at the cap", !d4.send)
  val d5 = AutomationClock.decide(7, 15, 9, 20, pacific(13, 40).timeInMillis, 6, 15, nowCal = pacific(14, 0))
  check("keeps going past 7 when cap is 15", d5.send)

  // Window.
  check("no send before 9", !AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = pacific(8, 59)).send)
  check("no send at 8 PM", !AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = pacific(20, 0)).send)

  val tue1030 = pacific(10, 30)
  check("A/B window sends Tuesday 10:30", AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = tue1030, abTestMode = true).send)
  val tue0945 = pacific(9, 45)
  check("A/B window waits before 10:00", !AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = tue0945, abTestMode = true).send)
  val tue1130 = pacific(11, 30)
  check("A/B window closed at 11:30", !AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = tue1130, abTestMode = true).send)
  val monday = AutomationClock.now().apply {
    set(2026, Calendar.DECEMBER, 7, 10, 30, 0)
    set(Calendar.MILLISECOND, 0)
  }
  check("A/B window closed on Monday", !AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = monday, abTestMode = true).send)
  check("standard mode still sends Monday 10:30", AutomationClock.decide(0, 15, 9, 20, 0, 6, 15, nowCal = monday).send)

  // A full weekday at 6-15 min spacing reaches 15 well before 8 PM.
  var t = pacific(9, 0).timeInMillis
  var sent = 0
  var lastSend = 0L
  var next = 0L
  val end = pacific(20, 0).timeInMillis
  while (t < end) {
    val c = AutomationClock.now().apply { timeInMillis = t }
    val dec = AutomationClock.decide(sent, 15, 9, 20, lastSend, 6, 15, nextEligibleAt = next, nowCal = c)
    if (dec.send) {
      sent++; lastSend = t; next = t + dec.waitMs
      if (sent == 15) println("     15th send at ${c.get(Calendar.HOUR_OF_DAY)}:${"%02d".format(c.get(Calendar.MINUTE))}")
    }
    t += min
  }
  check("15 sends in a day", sent == 15)

  if (failures > 0) {
    println("$failures failed")
    kotlin.system.exitProcess(1)
  }
  println("all passed")
}
