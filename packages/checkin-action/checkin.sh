#!/usr/bin/env bash
# Spooky Particles check-in. Reads SPOOKY_PING_URL, SPOOKY_STATUS and SPOOKY_NOTE from the environment.
# The link reaches curl through a config on stdin, so it is never on a command line and never printed.
# Exits 0 on every check-in problem (a warning, not a failed workflow), with one exception:
# an empty ping-url fails the step, unless SPOOKY_ALLOW_EMPTY=true keeps the old skip.
set -u

warn() { printf '::warning title=Spooky check-in::%s\n' "$1"; }

url="${SPOOKY_PING_URL:-}"
status="${SPOOKY_STATUS:-success}"
note="${SPOOKY_NOTE:-}"

if [ -z "$url" ]; then
  if [ "${SPOOKY_ALLOW_EMPTY:-false}" = "true" ]; then
    warn "ping-url is empty. Nothing was sent (allow-empty is true)."
    exit 0
  fi
  printf '::error title=Spooky check-in::Spooky check-in URL is empty: set the secret\n'
  exit 1
fi
# A plain https link with no quotes, backslashes, whitespace or line breaks, safe in a curl config line.
if [[ "$url" == *$'\n'* ]] || ! printf '%s' "$url" | grep -Eq '^https://[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$'; then
  warn "ping-url is not a valid https link. Nothing was sent."
  exit 0
fi

case "$status" in
  success) target="$url" ;;
  fail) path="${url%%\?*}"; target="${path%/}/fail${url#"$path"}" ;;
  *)
    warn "status must be success or fail. Nothing was sent."
    exit 0
    ;;
esac

if [ "${#note}" -gt 200 ]; then
  warn "note is longer than 200 characters. Only the first 200 were sent."
  note="${note:0:200}"
fi

body=""
if [ -n "$note" ]; then
  body="$(mktemp)"
  trap 'rm -f "$body"' EXIT
  printf '%s' "$note" > "$body"
fi

if [ -n "$body" ]; then
  printf 'url = "%s"\n' "$target" | curl -fsS --retry 3 --max-time 10 -o /dev/null -K - -H "content-type: text/plain" --data-binary "@$body" 2>/dev/null
else
  printf 'url = "%s"\n' "$target" | curl -fsS --retry 3 --max-time 10 -o /dev/null -K - 2>/dev/null
fi
code=$?

if [ "$code" -ne 0 ]; then
  warn "The check-in did not reach Spooky (curl exit $code). The workflow continues."
else
  echo "Spooky check-in sent ($status)."
fi
exit 0
