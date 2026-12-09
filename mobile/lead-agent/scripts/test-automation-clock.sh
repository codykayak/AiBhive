#!/usr/bin/env bash
# Compiles AutomationClock.kt with the JVM test harness and runs it. Needs kotlinc + java on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
out="${TMPDIR:-/tmp}/automation-clock-test.jar"
kotlinc native/android/AutomationClock.kt native/android-tests/AutomationClockTest.kt -include-runtime -d "$out" 2>&1 | grep -v '^warning' || true
java -cp "$out" com.aibhive.leadagent.AutomationClockTestKt
