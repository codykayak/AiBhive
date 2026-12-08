package com.aibhive.leadagent

import java.util.Calendar
import java.util.TimeZone

/**
 * Pacific schedule for unattended outreach.
 * The process wakes at 6:00 AM America/Los_Angeles. The first SMS waits for 9:00 on
 * weekdays and 11:00 on Saturday and Sunday, and never before 8:00 (TCPA).
 * Sending stops by the business end hour, capped at 8:00 PM.
 */
object AutomationClock {
  const val ZONE_ID = "America/Los_Angeles"
  const val WAKE_HOUR = 6

  fun zone(): TimeZone = TimeZone.getTimeZone(ZONE_ID)

  fun now(): Calendar = Calendar.getInstance(zone())

  fun dayKey(cal: Calendar = now()): String {
    return String.format(
      "%04d-%02d-%02d",
      cal.get(Calendar.YEAR),
      cal.get(Calendar.MONTH) + 1,
      cal.get(Calendar.DAY_OF_MONTH),
    )
  }

  fun hour(cal: Calendar = now()): Int = cal.get(Calendar.HOUR_OF_DAY)

  fun isWeekend(cal: Calendar = now()): Boolean {
    val day = cal.get(Calendar.DAY_OF_WEEK)
    return day == Calendar.SATURDAY || day == Calendar.SUNDAY
  }

  fun effectiveStart(startHour: Int, startHourWeekend: Int, cal: Calendar = now()): Int {
    return if (isWeekend(cal)) clampStart(startHourWeekend) else clampStart(startHour)
  }

  fun millisUntil(hour: Int, minute: Int = 0, from: Calendar = now()): Long {
    val target = from.clone() as Calendar
    target.set(Calendar.HOUR_OF_DAY, hour)
    target.set(Calendar.MINUTE, minute)
    target.set(Calendar.SECOND, 0)
    target.set(Calendar.MILLISECOND, 0)
    if (target.timeInMillis <= from.timeInMillis) target.add(Calendar.DATE, 1)
    return target.timeInMillis - from.timeInMillis
  }

  fun clampStart(startHour: Int): Int = startHour.coerceIn(8, 19)

  fun clampEnd(startHour: Int, endHour: Int): Int {
    val end = endHour.coerceAtMost(20)
    return if (end <= startHour) (startHour + 1).coerceAtMost(20) else end
  }

  data class Decision(val send: Boolean, val waitMs: Long, val reason: String)

  /**
   * @param sentAlready messages already counted today, before this decision
   */
  fun decide(
    sentAlready: Int,
    target: Int,
    startHour: Int,
    endHour: Int,
    lastSendAtMillis: Long,
    minDelayMin: Int,
    maxDelayMin: Int,
    nextEligibleAt: Long = 0L,
    startHourWeekend: Int = 11,
    nowCal: Calendar = now(),
  ): Decision {
    val start = effectiveStart(startHour, startHourWeekend, nowCal)
    val end = clampEnd(start, endHour)
    val hourNow = hour(nowCal)
    if (hourNow < WAKE_HOUR) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "waiting until 6:00 AM Pacific")
    }
    if (hourNow >= end) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "send window closed")
    }
    if (hourNow < start) {
      return Decision(false, millisUntil(start, 0, nowCal), "waiting for send window ($start:00)")
    }
    if (target <= 0 || sentAlready >= target) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "daily target reached ($sentAlready/$target)")
    }
    if (nextEligibleAt > nowCal.timeInMillis) {
      return Decision(false, nextEligibleAt - nowCal.timeInMillis, "spacing through the day")
    }
    val minGap = maxOf(minDelayMin, 6).coerceAtLeast(6) * 60_000L
    if (lastSendAtMillis > 0) {
      val since = nowCal.timeInMillis - lastSendAtMillis
      if (since in 0 until minGap) {
        return Decision(false, minGap - since, "pacing")
      }
    }
    return Decision(true, gapAfterSend(sentAlready + 1, target, nowCal, end, minDelayMin, maxDelayMin), "send")
  }

  fun gapAfterSend(
    sentAfterThis: Int,
    target: Int,
    nowCal: Calendar,
    endHour: Int,
    minDelayMin: Int,
    maxDelayMin: Int,
  ): Long {
    val minGap = maxOf(minDelayMin, 6).coerceAtLeast(6) * 60_000L
    val maxGap = maxOf(maxDelayMin, 15).coerceAtLeast(6) * 60_000L
    val spread = (maxGap - minGap).coerceAtLeast(1L)
    val floor = minGap + kotlin.random.Random.nextLong(spread)
    val end = (nowCal.clone() as Calendar).apply {
      set(Calendar.HOUR_OF_DAY, endHour)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
    val timeLeft = (end.timeInMillis - nowCal.timeInMillis).coerceAtLeast(minGap)
    val remaining = (target - sentAfterThis).coerceAtLeast(1)
    val even = timeLeft / remaining
    val jittered = even * (70 + kotlin.random.Random.nextInt(41)) / 100
    return maxOf(floor, jittered).coerceAtMost(timeLeft)
  }
}
