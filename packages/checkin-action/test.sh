#!/bin/sh
# Tests for checkin.sh with a stand-in curl: the link never reaches argv or output,
# the right URL and body are sent, and every problem is a warning with exit 0.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
mkdir "$T/bin"
cat > "$T/bin/curl" <<'SHIM'
#!/bin/sh
printf '%s\n' "$*" > "$T_DIR/argv"
cat > "$T_DIR/config"
body=""; prev=""
for a in "$@"; do [ "$prev" = "--data-binary" ] && body="${a#@}"; prev="$a"; done
if [ -n "$body" ]; then cat "$body" > "$T_DIR/body"; else rm -f "$T_DIR/body"; fi
exit "${FAKE_CURL_EXIT:-0}"
SHIM
chmod +x "$T/bin/curl"
export T_DIR="$T"
URL="https://spookyparticles.com/api/ping/secrettoken123"
fails=0
run() { PATH="$T/bin:$PATH" SPOOKY_ALLOW_EMPTY="${ALLOW_EMPTY:-}" SPOOKY_PING_URL="$1" SPOOKY_STATUS="$2" SPOOKY_NOTE="$3" bash "$HERE/checkin.sh" > "$T/out" 2>&1 && echo 0 || echo $?; }
check() { if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi; }

rm -f "$T/config"
code=$(run "$URL" success "")
check "success exits 0" '[ "$code" = 0 ]'
check "success sends the link through the config" 'grep -qx "url = \"$URL\"" "$T/config"'
check "link is not in argv" '! grep -q secrettoken123 "$T/argv"'
check "link is not in output" '! grep -q secrettoken123 "$T/out"'
check "success sends no body" '[ ! -f "$T/body" ]'
check "uses the agreed curl flags" 'grep -q -- "-fsS --retry 3 --max-time 10" "$T/argv"'

code=$(run "$URL/" fail "import step failed")
check "fail exits 0" '[ "$code" = 0 ]'
check "fail goes to /fail" 'grep -qx "url = \"$URL/fail\"" "$T/config"'
check "note is the POST body" '[ "$(cat "$T/body")" = "import step failed" ]'
check "link is not in argv on fail" '! grep -q secrettoken123 "$T/argv"'

code=$(run "$URL?source=workflow" fail "")
check "fail goes before the query string" '[ "$code" = 0 ] && grep -qx "url = \"$URL/fail?source=workflow\"" "$T/config"'

long=$(printf '%0250d' 0)
code=$(run "$URL" success "$long")
check "long note is cut to 200" '[ "$(wc -c < "$T/body" | tr -d " ")" = 200 ]'
check "long note warns" 'grep -q "::warning" "$T/out"'

FAKE_CURL_EXIT=22; export FAKE_CURL_EXIT
code=$(run "$URL" success "")
check "curl error exits 0" '[ "$code" = 0 ]'
check "curl error warns with the exit code" 'grep -q "curl exit 22" "$T/out"'
check "curl error does not print the link" '! grep -q secrettoken123 "$T/out"'
unset FAKE_CURL_EXIT

rm -f "$T/config"
code=$(run "" success "")
check "empty link fails the step with the message, sends nothing" '[ "$code" = 1 ] && [ ! -f "$T/config" ] && grep -q "Spooky check-in URL is empty: set the secret" "$T/out"'
code=$(run "" success "")
check "unset secret (empty string from expression) fails the same way" '[ "$code" = 1 ] && grep -q "URL is empty: set the secret" "$T/out"'
ALLOW_EMPTY=true; export ALLOW_EMPTY
code=$(run "" success "")
check "allow-empty true keeps the old skip" '[ "$code" = 0 ] && [ ! -f "$T/config" ] && ! grep -q "::error" "$T/out"'
ALLOW_EMPTY=false; export ALLOW_EMPTY
code=$(run "" success "")
check "allow-empty false still fails" '[ "$code" = 1 ]'
unset ALLOW_EMPTY
code=$(run 'https://x.test/a" -o /tmp/p' success "")
check "a link with a quote is refused" '[ "$code" = 0 ] && [ ! -f "$T/config" ] && grep -q "not a valid" "$T/out"'
code=$(run "$(printf 'https://x.test/a\nb')" success "")
check "a link with a newline is refused" '[ "$code" = 0 ] && [ ! -f "$T/config" ] && grep -q "not a valid" "$T/out"'
code=$(run "http://spookyparticles.com/api/ping/x" success "")
check "plain http is refused" '[ "$code" = 0 ] && [ ! -f "$T/config" ]'
code=$(run "$URL" maybe "")
check "unknown status sends nothing" '[ "$code" = 0 ] && [ ! -f "$T/config" ] && grep -q "success or fail" "$T/out"'

[ "$fails" -eq 0 ] && echo "checkin-action: all passed" || { echo "checkin-action: $fails failed"; exit 1; }
