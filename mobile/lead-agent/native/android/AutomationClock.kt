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
    abTestMode: Boolean = false,
  ): Decision {
    if (abTestMode) {
      val day = nowCal.get(Calendar.DAY_OF_WEEK)
      val mins = hour(nowCal) * 60 + nowCal.get(Calendar.MINUTE)
      val inDays = day == Calendar.TUESDAY || day == Calendar.WEDNESDAY || day == Calendar.THURSDAY
      if (!inDays || mins < 10 * 60) {
        return Decision(false, 15 * 60_000L, "A/B window is Tue–Thu 10:00–11:30 AM Pacific")
      }
      if (mins >= 11 * 60 + 30) {
        return Decision(false, 15 * 60_000L, "A/B window closed")
      }
    }
    val start = effectiveStart(startHour, startHourWeekend, nowCal)
    val end = clampEnd(start, endHour)
    val hourNow = hour(nowCal)
    if (hourNow < WAKE_HOUR) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "waiting until 6:00 AM Pacific")
    }
    if (!abTestMode && hourNow >= end) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "send window closed")
    }
    if (!abTestMode && hourNow < start) {
      return Decision(false, millisUntil(start, 0, nowCal), "waiting for send window ($start:00)")
    }
    if (target <= 0 || sentAlready >= target) {
      return Decision(false, millisUntil(WAKE_HOUR, 0, nowCal), "daily target reached ($sentAlready/$target)")
    }
    val minGap = minGapMs(minDelayMin)
    val maxGap = maxGapMs(minDelayMin, maxDelayMin)
    if (nextEligibleAt > nowCal.timeInMillis) {
      // Cap the stored wait at the configured max spacing (from now, and from the last send)
      // so a stale value saved by an older build cannot stall outreach for hours.
      var wait = (nextEligibleAt - nowCal.timeInMillis).coerceAtMost(maxGap)
      if (lastSendAtMillis > 0) {
        val since = nowCal.timeInMillis - lastSendAtMillis
        if (since >= 0) wait = minOf(wait, maxGap - since)
      }
      if (wait > 0) return Decision(false, wait, "spacing")
    }
    if (lastSendAtMillis > 0) {
      val since = nowCal.timeInMillis - lastSendAtMillis
      if (since in 0 until minGap) {
        return Decision(false, minGap - since, "pacing")
      }
    }
    return Decision(true, gapAfterSend(minDelayMin, maxDelayMin), "send")
  }

  /** Configured min spacing, never under 6 minutes. */
  fun minGapMs(minDelayMin: Int): Long = minDelayMin.coerceAtLeast(MIN_SPACING_MINUTES) * 60_000L

  /** Configured max spacing, never under the min. */
  fun maxGapMs(minDelayMin: Int, maxDelayMin: Int): Long = maxOf(minGapMs(minDelayMin), maxDelayMin * 60_000L)

  const val MIN_SPACING_MINUTES = 6

  /**
   * Wait after a send: a random gap between the configured min and max spacing.
   * (Before 1.6.1 this spread a random 5-15 "target" over the rest of the day, which made
   * gaps of 1-2 hours and ignored the daily cap and spacing settings.)
   */
  fun gapAfterSend(minDelayMin: Int, maxDelayMin: Int, random: kotlin.random.Random = kotlin.random.Random): Long {
    val minGap = minGapMs(minDelayMin)
    val maxGap = maxGapMs(minDelayMin, maxDelayMin)
    if (maxGap <= minGap) return minGap
    return minGap + random.nextLong(maxGap - minGap + 1)
  }
}
