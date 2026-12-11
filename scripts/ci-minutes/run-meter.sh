#!/usr/bin/env bash
# Agent Mac run script for the Actions spend meter. launchd runs the installed copy in ~/SpookyMeter/bin.
# It pulls and runs no repo code: bin/ is filled by install-meter.sh from a reviewed commit.
# Refuses to run unless the env file is mode 600. The link in SPOOKY_PING_ACTIONS_BILLING reaches curl
# on stdin, so it is never printed.
set -u
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
home="$HOME/SpookyMeter"
envfile="$home/env"
mode="$(stat -f %Lp "$envfile" 2>/dev/null || echo missing)"
if [ "$mode" != "600" ]; then
  echo "$(date -u +%FT%TZ) env file mode is $mode, need 600; not run, no ping"
  exit 1
fi
set -a; . "$envfile"; set +a
out="$(python3 -I "$home/bin/billing-meter.py")"
status="$(printf '%s\n' "$out" | sed -n 1p)"
note="$(printf '%s\n' "$out" | sed -n 2p)"
echo "$(date -u +%FT%TZ) $status $note"
url="${SPOOKY_PING_ACTIONS_BILLING:-}"
[ -n "$url" ] || { echo "no check-in link set"; exit 1; }
if [ "$status" = "OK" ]; then
  target="$url"
else
  path="${url%%\?*}"
  target="${path%/}/fail${url#"$path"}"
fi
if printf 'url = "%s"\n' "$target" | curl -fsS --retry 3 --max-time 10 -o /dev/null -K - -H "content-type: text/plain" --data-binary "$note" 2>/dev/null; then
  echo "ping sent ($status)"
else
  echo "ping failed"
fi
exit 0
