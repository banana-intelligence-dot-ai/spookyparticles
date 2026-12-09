#!/bin/sh
# Tests estimate.sh: fixture mode (skipped and unfinished jobs, rounding up, thresholds), and API mode
# with a stand-in curl (success, failed call, empty reply, too many runs).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
SUFFIX="(spooky-particles only; about 95% of the org's minutes)"
cat > "$d/jobs.json" <<'JSON'
[
 {"started_at":"2026-12-01T00:00:00Z","completed_at":"2026-12-01T00:01:01Z","steps":[{"n":1}]},
 {"started_at":"2026-12-01T00:00:00Z","completed_at":"2026-12-01T00:00:30Z","steps":[{"n":1}]},
 {"started_at":"2026-12-01T00:00:00Z","completed_at":"2026-12-01T00:00:00Z","steps":[]},
 {"started_at":"2026-12-01T00:00:00Z","completed_at":"2026-12-01T00:01:00Z","steps":[{"n":1}]},
 {"started_at":"2026-12-01T00:00:00Z","completed_at":null,"steps":[{"n":1}]}
]
JSON
fail() { echo "FAIL $1"; exit 1; }
out=$(sh "$here/estimate.sh" "$d/jobs.json")
[ "$out" = "4 of 3,000 CI minutes used this month $SUFFIX" ] || fail "total: $out"
GITHUB_OUTPUT="$d/o" BUDGET=5 sh "$here/estimate.sh" "$d/jobs.json" >/dev/null
grep -qx "minutes=4" "$d/o" && grep -qx "status=fail" "$d/o" || fail "4 of 5 should fail (80 percent)"
: > "$d/o"; GITHUB_OUTPUT="$d/o" BUDGET=6 sh "$here/estimate.sh" "$d/jobs.json" >/dev/null
grep -qx "status=success" "$d/o" || fail "4 of 6 should pass"
echo '[]' > "$d/e.json"
[ "$(sh "$here/estimate.sh" "$d/e.json")" = "0 of 3,000 CI minutes used this month $SUFFIX" ] || fail "empty"

# API mode. Two runs, each with one 3 minute job (130 s rounds up to 3), so 6 minutes.
mkdir "$d/bin"
cat > "$d/bin/curl" <<'SHIM'
#!/bin/sh
[ -n "${FAKE_FAIL:-}" ] && exit 22
[ -n "${FAKE_EMPTY:-}" ] && exit 0
for a in "$@"; do u="$a"; done
case "$u" in
  *"/jobs?"*) echo '{"jobs":[{"started_at":"2026-12-01T00:00:00Z","completed_at":"2026-12-01T00:02:10Z","steps":[{"n":1}]}]}' ;;
  *"page=1") echo "{\"total_count\":${FAKE_TOTAL:-2},\"workflow_runs\":[{\"id\":1},{\"id\":2}]}" ;;
  *) echo '{"total_count":2,"workflow_runs":[]}' ;;
esac
SHIM
chmod +x "$d/bin/curl"
api() { PATH="$d/bin:$PATH" GITHUB_TOKEN=x GITHUB_REPOSITORY=o/r sh "$here/estimate.sh" "$@"; }
out=$(api 2>&1) || fail "api mode failed: $out"
case "$out" in "6 of 3,000"*) ;; *) fail "api total: $out" ;; esac
(export FAKE_FAIL=1; api) >/dev/null 2>&1 && fail "failed API call must exit non-zero"
(export FAKE_EMPTY=1; api) >/dev/null 2>&1 && fail "empty API reply must exit non-zero"
msg=$(export FAKE_TOTAL=1001; api 2>&1) && fail "over 1000 runs must exit non-zero"
case "$msg" in *"over the 1,000"*) ;; *) fail "over-1000 message: $msg" ;; esac
echo "PASS ci-minutes"
