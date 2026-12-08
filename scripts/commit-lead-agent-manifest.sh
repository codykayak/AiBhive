#!/usr/bin/env bash
# Commit public/lead-agent-releases.json onto the latest main-fixed and push it.
# A dirty APK build tree must not be able to abort this step (the Oct 2026 failure
# was `git pull --rebase` stopping on unstaged files after the APK upload).
set -euo pipefail

if [[ "${CI:-}" != "true" && "${LEAD_AGENT_MANIFEST_PUSH:-}" != "1" ]]; then
  echo "Refusing to push the Lead Agent manifest outside CI." >&2
  echo "Set LEAD_AGENT_MANIFEST_PUSH=1 to run this on purpose." >&2
  exit 1
fi

cd "$(dirname "$0")/.."
MANIFEST="public/lead-agent-releases.json"
if [[ ! -f "$MANIFEST" ]]; then
  echo "Missing $MANIFEST" >&2
  exit 1
fi

cp "$MANIFEST" /tmp/lead-agent-releases.json
git config user.name "github-actions[bot]"
git config user.email "github-actions[bot]@users.noreply.github.com"

# Drop build debris (APK, gradle outputs, node_modules dirt) before any rebase.
git reset --hard HEAD
git clean -fd \
  -e node_modules \
  -e mobile/lead-agent/node_modules \
  -e mobile/lead-agent/android/.gradle \
  -e /tmp/lead-agent-releases.json \
  || true

attempt=1
while [[ "$attempt" -le 5 ]]; do
  git fetch origin main-fixed
  git checkout -B lead-agent-manifest-publish origin/main-fixed
  cp /tmp/lead-agent-releases.json "$MANIFEST"
  git add -- "$MANIFEST"
  if git diff --staged --quiet; then
    echo "Lead Agent manifest unchanged"
    exit 0
  fi
  git commit -m "chore(lead-agent): publish APK manifest (Firebase) [skip-apk]"
  if git push origin HEAD:main-fixed; then
    echo "Pushed lead-agent manifest to main-fixed"
    exit 0
  fi
  echo "manifest push failed (attempt ${attempt})" >&2
  attempt=$((attempt + 1))
  sleep $((attempt * 5))
done

echo "Failed to push lead-agent manifest to main-fixed" >&2
exit 1
