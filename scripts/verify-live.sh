#!/bin/sh
# Use the real app the way a visitor and an agent would, read-only. Default: production.
# The one exception: with SPOOKY_WRITE_KEY set, it sends one PATCH to the paused house check-in (a fallback save), and nothing else.
# sh scripts/verify-live.sh [base-url]   (e.g. http://localhost:3000 for a dev server)
base=${1:-https://spookyparticles.com}
fails=0
# Our own checks carry the monitor marks so they never count as visits or agent use (/bot).
mon="SpookyParticles-Monitor/1.0 (+https://spookyparticles.com/bot)"
check() { # check <path> <want status> [text the body must contain]
  body=$(mktemp)
  code=$(curl -s -o "$body" -w '%{http_code}' --max-time 15 -A "$mon" -H 'X-Spooky-Monitor: 1' "$base$1")
  if [ "$code" != "$2" ]; then echo "FAIL $1: http $code, want $2"; fails=$((fails + 1))
  elif [ -n "${3:-}" ] && ! grep -qi -- "$3" "$body"; then echo "FAIL $1: missing \"$3\""; fails=$((fails + 1))
  else echo "ok   $1"; fi
  rm -f "$body"
}
check / 200 "cron job and deploy monitoring"
check /setup.md 200 "Spooky"
check /skill.md 200 "Spooky"
check /llms.txt 200 "Spooky"
check /openapi.json 200 '"openapi"'
check /.well-known/mcp.json 200 "api/mcp"
check /api/v1/demo 200 "demo"
check /agentsforum.md 200
check /forum 200
check /vibeops 200
check /automate-fixes 200
check /app 307
check /api/health/watch 200 '"ok":true'
# The sha the test-guard page tells people to pin has the Action on the public mirror.
sha=$(curl -s --max-time 15 -A "$mon" -H 'X-Spooky-Monitor: 1' "$base/ai-agent-skipped-tests" | grep -o 'packages/test-guard@[0-9a-f]\{40\}' | head -1 | cut -d@ -f2)
if [ -n "$sha" ] && curl -fsS --max-time 15 -o /dev/null "https://raw.githubusercontent.com/banana-intelligence-dot-ai/spookyparticles/$sha/packages/test-guard/action.yml"; then echo "ok   test-guard pinned sha ${sha%"${sha#???????}"} has action.yml"; else echo "FAIL /ai-agent-skipped-tests: pinned sha \"$sha\" has no packages/test-guard/action.yml on the mirror"; fails=$((fails + 1)); fi
# The MCP endpoint answers, and refuses a tool call with no key. (Describing itself, tools/list, may be keyless.)
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -A "$mon" -H 'X-Spooky-Monitor: 1' -X POST "$base/api/mcp" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_jobs","arguments":{}}}')
if [ "$code" = 401 ]; then echo "ok   /api/mcp refuses a tool call with no key"; else echo "FAIL /api/mcp tools/call: http $code, want 401"; fails=$((fails + 1)); fi
# B21b: saving a fallback on the paused house check-in is never refused and warns of nothing when its workflow is active. The key goes in on stdin; skips without it.
if [ -n "${SPOOKY_WRITE_KEY:-}" ]; then
  body=$(mktemp)
  code=$(printf 'header = "Authorization: Bearer %s"\n' "$SPOOKY_WRITE_KEY" | curl -K - -s -o "$body" -w '%{http_code}' --max-time 30 -A "$mon" -H 'X-Spooky-Monitor: 1' -X PATCH "$base/api/v1/checkins/7a1c5f94-83af-406a-8471-14fa077146ef" -H 'content-type: application/json' -d '{"fallback":{"repo":"banana-intelligence-dot-ai/spooky-particles","workflow":"fallback-noop.yml","ref":"master"}}')
  if [ "$code" != 200 ]; then echo "FAIL fallback save on the house check-in: http $code, want 200"; fails=$((fails + 1))
  elif grep -q '"warnings"' "$body"; then echo "FAIL fallback save on the house check-in: the response carries warnings"; fails=$((fails + 1))
  elif grep -q '"actions":"\(error\|not_installed\|not_found\)"' "$body"; then echo "FAIL fallback save on the house check-in: the Actions check could not read the workflow"; fails=$((fails + 1))
  elif ! grep -q '"actions":"active"' "$body"; then echo "FAIL fallback save on the house check-in: no Actions check result in the response"; fails=$((fails + 1))
  else echo "PASS fallback save on the house check-in: 200, workflow active, no warnings"; fi
  rm -f "$body"
else
  echo "skip fallback save check (SPOOKY_WRITE_KEY not set)"
fi
[ "$fails" = 0 ] && echo "All live checks passed." || {
  echo "$fails live checks failed."
  echo 'Before you roll the site back, run `git log -1 --first-parent --format=%h origin/master -- scripts/cli-archive/manifest.json`. Never go back past that commit: setup scripts saved since then ask for files that an older site does not have. Revert the bad change and move forward instead.'
}
exit "$fails"
