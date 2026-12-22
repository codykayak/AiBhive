#!/usr/bin/env bash
# Compiles AutomationClock.kt with the JVM test harness and runs it. Needs kotlinc + java on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${TMPDIR:-/tmp}/automation-clock-test.jar"
kotlinc native/android/AutomationClock.kt native/android-tests/AutomationClockTest.kt -include-runtime -d "$out" 2>&1 | grep -v '^warning' || true
java -cp "$out" com.aibhive.leadagent.AutomationClockTestKt
rcs_out="${TMPDIR:-/tmp}/rcs-parser-test.jar"
kotlinc native/android/RcsNotificationParser.kt native/android-tests/RcsNotificationParserTest.kt -include-runtime -d "$rcs_out" 2>&1 | grep -v '^warning' || true
java -cp "$rcs_out" com.aibhive.leadagent.RcsNotificationParserTestKt
