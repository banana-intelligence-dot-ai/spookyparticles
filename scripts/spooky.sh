#!/bin/sh

# One safe entry point for a coding agent. Keys stay in memory and reach curl on stdin only.

here=$(CDPATH='' cd "$(dirname "$0")" && pwd)
# How to name this script in messages: the repo path in a checkout, the installed path otherwise.
case $here in
  */scripts) me=scripts/spooky.sh ;;
  *) me=$here/spooky.sh ;;
esac
base_url=${SPOOKY_URL:-https://spookyparticles.com}
while [ "${base_url%/}" != "$base_url" ]; do base_url=${base_url%/}; done

# The sibling scripts this one runs, each pinned by sha256. The table is generated:
# `node apps/web/scripts/sync-cli.mjs --write-pins` rewrites it, and a test fails when it drifts.
# BEGIN pins
pin_for() {
  case "$1" in
    install.sh) echo 5d7a5e0d87cf13e9aeeb44a6e31db1580b57c731b252539f87a89fa7919a227f ;;
    spooky-inbox.sh) echo e8ae42c9fac094faf501105f6a1200a314f80b744441f05fd5541f543892e677 ;;
    spooky-fixer.sh) echo b57f43596f44d51b9d09a561638d643ce65c7494f1f4f8e41d2a48a2571ceab7 ;;
    SKILL.md) echo e78e34155a6761267755ac9a7306cef1646c76f6706b3c7c438561a4a04ef8ea ;;
  esac
}
# END pins

sha_of() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else sha256sum "$1" | cut -d' ' -f1; fi
}

download_current_script() {
  printf 'Download the current script: mkdir -p ~/.config/spooky && curl -fsS https://spookyparticles.com/spooky.sh -o "$HOME/.config/spooky/spooky.sh"\n' >&2
}

# Run from a repo checkout, the siblings sit next to this file. Run from the site copy
# (curl https://spookyparticles.com/spooky.sh), fetch each one from the same site. Either way a
# sibling must match its pinned hash: a different file there is fetched again, and a fetch that
# does not match is refused. SPOOKY_URL changes where it is fetched from, never what it must be.
part() {
  want=$(pin_for "$1")
  [ -n "$want" ] || { printf 'No pinned hash for %s.\n' "$1" >&2; return 1; }
  target="$here/agent-inbox/$1"
  if [ -f "$target" ] && [ "$(sha_of "$target")" = "$want" ]; then return 0; fi
  mkdir -p "$here/agent-inbox" || return 1
  tmp="$target.tmp.$$"
  curl -fsS "$base_url/spooky-files/$want-$1" -o "$tmp" || {
    rm -f "$tmp"
    printf 'Could not fetch %s from %s.\n' "$1" "$base_url" >&2
    download_current_script
    return 1
  }
  if [ "$(sha_of "$tmp")" != "$want" ]; then
    rm -f "$tmp"
    printf 'Refusing %s: its sha256 is not the pinned value. Nothing was run.\n' "$1" >&2
    download_current_script
    return 1
  fi
  mv "$tmp" "$target"
}

usage() {
  cat <<'EOF'
Usage: sh spooky.sh COMMAND

Commands:
  start [--write] [--sign-in-again]
                           Sign in if needed, then wait for GitHub and Vercel
  status                   Show setup status
  verify                   Verify the key, a project connection, and a check-in
  problems                 Show the incidents inbox
  alerts [ARGS...]         Install agent alerts
  fixer [ARGS...]          Set up the automatic fixer
  help                     Show this help
EOF
}

key_file() {
  if [ -n "${XDG_CONFIG_HOME:-}" ]; then
    printf '%s/spooky/agent-key' "$XDG_CONFIG_HOME"
  elif [ -n "${HOME:-}" ]; then
    printf '%s/.config/spooky/agent-key' "$HOME"
  fi
}

load_saved_key() {
  saved_key=
  if command -v security >/dev/null 2>&1; then
    saved_key=$(security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null) || saved_key=
  fi
  if [ -z "$saved_key" ]; then
    saved_file=$(key_file)
    if [ -n "$saved_file" ] && [ -r "$saved_file" ]; then
      IFS= read -r saved_key < "$saved_file" || [ -n "$saved_key" ] || saved_key=
    fi
  fi
  carriage_return=$(printf '\r')
  saved_key=${saved_key%"$carriage_return"}
  [ -n "$saved_key" ] || return 1
  printf '%s' "$saved_key"
}

load_key() {
  if [ -n "${SPOOKY_API_KEY:-}" ]; then
    printf '%s' "$SPOOKY_API_KEY"
    return 0
  fi
  load_saved_key
}

need_key() {
  key=$(load_key) || key=
  if [ -z "$key" ]; then
    printf 'Not signed in. Run: sh %s start\n' "$me" >&2
    exit 1
  fi
}

authorized_get() {
  printf 'Authorization: Bearer %s\n' "$key" | curl -q -fsS -H @- "$1"
}

verify_key() {
  me_status=$(printf 'Authorization: Bearer %s\n' "$key" | curl -q -fsS -o /dev/null -w '%{http_code}' -H @- "$base_url/api/v1/me" 2>/dev/null)
  case "$me_status" in
    200) return 0 ;;
    401) printf 'The key was revoked or is wrong. Run: sh %s start --sign-in-again\n' "$me" >&2 ;;
    403) printf 'The key lacks read scope. Use a Read key or run: sh %s start --sign-in-again\n' "$me" >&2 ;;
    ''|000) printf 'Spooky could not be reached at %s.\n' "$base_url" >&2 ;;
    *) printf 'Spooky returned HTTP %s while checking this key.\n' "$me_status" >&2 ;;
  esac
  exit 1
}

setup_text() {
  authorized_get "$base_url/api/v1/setup?format=text"
}

status_field() {
  printf '%s' "$1" | sed -n "s/.*\"$2\":[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
}

verify_json() {
  mode=$1
  if command -v jq >/dev/null 2>&1; then
    case "$mode" in
      setup) jq -r 'if type == "object" then [(.github // ""), (.vercel // "")] | @tsv else error("object expected") end' ;;
      checkins) jq -r 'if (.jobs | type) == "array" then [(.jobs | length), ([.jobs[] | select(.lastPingAt != null)] | length), ([.jobs[] | select(.lastPingAt == null) | .name] | join(", "))] | @tsv else error("jobs expected") end' ;;
    esac
    return $?
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -I -c '
import json, sys
mode = sys.argv[1]
value = json.load(sys.stdin)
if not isinstance(value, dict): raise ValueError("object expected")
if mode == "setup":
    print(str(value.get("github") or "") + "\t" + str(value.get("vercel") or ""))
else:
    jobs = value.get("jobs")
    if not isinstance(jobs, list): raise ValueError("jobs expected")
    pinged = [job for job in jobs if isinstance(job, dict) and job.get("lastPingAt") is not None]
    waiting = [str(job.get("name") or "unnamed job") for job in jobs if isinstance(job, dict) and job.get("lastPingAt") is None]
    print(str(len(jobs)) + "\t" + str(len(pinged)) + "\t" + ", ".join(waiting))
' "$mode"
    return $?
  fi
  return 127
}

verify_get() {
  verify_url=$1
  verify_body=$2
  verify_status=$(printf 'Authorization: Bearer %s\n' "$key" | curl -q -sS -o "$verify_body" -w '%{http_code}' -H @- "$verify_url" 2>/dev/null)
  verify_curl_status=$?
  [ "$verify_curl_status" -eq 0 ] || return 2
  return 0
}

verify() {
  [ $# -eq 0 ] || { usage >&2; exit 2; }
  key=$(load_key) || key=
  first_missing=
  network_error=false
  verify_dir=$(mktemp -d "${TMPDIR:-/tmp}/spooky-verify.XXXXXX") || {
    printf 'Key: FAIL - Could not make a temporary directory.\n'
    printf 'Project: FAIL - Could not run this check.\n'
    printf 'Check-in: FAIL - Could not run this check.\n'
    printf 'FAIL: Key\n'
    return 1
  }
  trap 'rm -rf "$verify_dir"' 0 HUP INT TERM

  if [ -z "$key" ]; then
    printf 'Key: FAIL - No stored key. Run sh %s start --sign-in-again.\n' "$me"
    printf 'Project: FAIL - Cannot check until the key works.\n'
    printf 'Check-in: FAIL - Cannot check until the key works.\n'
    printf 'FAIL: Key\n'
    return 1
  fi

  if ! verify_get "$base_url/api/v1/setup" "$verify_dir/setup.json"; then
    printf 'Key: FAIL - Could not reach %s.\n' "$base_url"
    printf 'Project: FAIL - Could not check because Spooky could not be reached.\n'
    printf 'Check-in: FAIL - Could not check because Spooky could not be reached.\n'
    printf 'FAIL: Key\n'
    return 2
  fi
  if [ "$verify_status" != 200 ]; then
    printf 'Key: FAIL - The stored key was rejected. Run sh %s start --sign-in-again.\n' "$me"
    printf 'Project: FAIL - Cannot check until the key works.\n'
    printf 'Check-in: FAIL - Cannot check until the key works.\n'
    printf 'FAIL: Key\n'
    return 1
  fi
  printf 'Key: OK\n'

  setup_values=$(verify_json setup < "$verify_dir/setup.json" 2>/dev/null) || setup_values=
  IFS="$(printf '\t')" read -r github_status vercel_status <<EOF
$setup_values
EOF
  # Check-ins first, so a setup with no host passes on a watched check alone. Lines still print Key, Project, Check-in.
  checkin_ok=false
  checkin_missing=false
  if ! verify_get "$base_url/api/v1/checkins" "$verify_dir/checkins.json"; then
    checkin_line=$(printf 'Check-in: FAIL - Could not reach %s.' "$base_url")
    network_error=true
    checkin_missing=true
  elif [ "$verify_status" != 200 ]; then
    checkin_line=$(printf 'Check-in: FAIL - Spooky returned HTTP %s.' "$verify_status")
    checkin_missing=true
  else
    checkin_values=$(verify_json checkins < "$verify_dir/checkins.json" 2>/dev/null) || checkin_values=
    IFS="$(printf '\t')" read -r job_count pinged_count waiting_jobs <<EOF
$checkin_values
EOF
    if [ "${pinged_count:-0}" -gt 0 ] 2>/dev/null; then
      checkin_line='Check-in: OK'
      checkin_ok=true
    elif [ "${job_count:-0}" -eq 0 ] 2>/dev/null; then
      checkin_line='Check-in: FAIL - No check-in jobs. See "Check-ins for scheduled jobs" at https://spookyparticles.com/setup.md.'
      checkin_missing=true
    elif [ -n "$waiting_jobs" ]; then
      checkin_line=$(printf 'Check-in: FAIL - Waiting for %s.' "$waiting_jobs")
      checkin_missing=true
    else
      checkin_line='Check-in: FAIL - Could not read the check-in response.'
      checkin_missing=true
    fi
  fi

  if [ "$github_status" = synced ] || [ "$vercel_status" = synced ]; then
    printf 'Project: OK\n'
  elif [ "$checkin_ok" = true ]; then
    printf 'Project: OK - No host connected. A watched check has reported.\n'
  else
    printf 'Project: FAIL - No connected project. Connect Vercel at https://spookyparticles.com/app, or see "No host: watch a URL" at https://spookyparticles.com/setup.md#no-host-watch-a-url.\n'
    first_missing=Project
  fi
  printf '%s\n' "$checkin_line"
  if [ "$checkin_missing" = true ]; then [ -n "$first_missing" ] || first_missing=Check-in; fi

  if [ -z "$first_missing" ]; then
    printf 'PASS\n'
    return 0
  fi
  printf 'FAIL: %s\n' "$first_missing"
  [ "$network_error" = false ] || return 2
  return 1
}

start() {
  sign_in_again=false
  access=read
  environment_key_was_set=false
  [ -z "${SPOOKY_API_KEY:-}" ] || environment_key_was_set=true
  # SPOOKY_SIGN_IN_AGAIN=1 in the environment does the same as the flag, so a person can try
  # setup from scratch on a machine that already has a saved key, without telling the agent.
  if [ "${SPOOKY_SIGN_IN_AGAIN:-}" = 1 ]; then sign_in_again=true; fi
  while [ $# -gt 0 ]; do
    case "$1" in
      --sign-in-again) sign_in_again=true ;;
      --write) access=write; sign_in_again=true ;;
      *) usage >&2; exit 2 ;;
    esac
    shift
  done

  key=$(load_key) || key=
  if [ "$sign_in_again" = true ] || [ -z "$key" ]; then
    if [ "$sign_in_again" = true ]; then
      part spooky-fixer.sh || exit 1
      SPOOKY_DEVICE_ACCESS=$access SPOOKY_SIGN_IN_AGAIN=1 sh "$here/agent-inbox/spooky-fixer.sh" --sign-in || exit $?
      key=$(load_saved_key) || key=
      if [ "$environment_key_was_set" = true ] && [ -n "$key" ] && [ "$key" != "$SPOOKY_API_KEY" ]; then
        printf 'This shell still has the old SPOOKY_API_KEY. Run: unset SPOOKY_API_KEY\n'
      fi
    else
      part spooky-fixer.sh || exit 1
      SPOOKY_DEVICE_ACCESS=$access sh "$here/agent-inbox/spooky-fixer.sh" --sign-in || exit $?
      key=$(load_key) || key=
    fi
  fi
  if [ -z "$key" ]; then
    printf 'Sign-in finished, but its key could not be loaded. Run start again.\n' >&2
    exit 1
  fi
  verify_key

  attempt=0
  last_text=
  last_json=
  while [ "$attempt" -lt 90 ]; do
    attempt=$((attempt + 1))
    if current_json=$(authorized_get "$base_url/api/v1/setup" 2>/dev/null); then
      # The text costs a second read, so fetch it only when the status changed.
      if [ "$current_json" != "$last_json" ]; then
        current_text=$(setup_text 2>/dev/null) || current_text=
        if [ -n "$current_text" ] && [ "$current_text" != "$last_text" ]; then
          printf '%s\n' "$current_text"
          last_text=$current_text
        fi
      fi
      last_json=$current_json
      if printf '%s' "$last_json" | grep -q '"ready":[[:space:]]*true'; then
        if [ -z "$last_text" ]; then setup_text || exit 1; fi
        authorized_get "$base_url/api/v1/incidents?format=text"
        return 0
      fi
    else
      printf 'Spooky did not answer this setup check. Trying again.\n' >&2
    fi
    if [ "$attempt" -lt 90 ]; then
      printf 'Waiting for GitHub and Vercel (or a first watched URL), check %s of 90.\n' "$attempt"
      sleep 10
    fi
  done

  github=$(status_field "$last_json" github)
  vercel=$(status_field "$last_json" vercel)
  [ -n "$github" ] || github=unknown
  [ -n "$vercel" ] || vercel=unknown
  printf 'Timed out after 15 minutes. GitHub is %s; Vercel is %s.\n' "$github" "$vercel" >&2
  return 3
}

command=${1:-help}
[ $# -eq 0 ] || shift
case "$command" in
  start) start "$@" ;;
  status)
    [ $# -eq 0 ] || { usage >&2; exit 2; }
    need_key
    setup_text
    ;;
  verify)
    verify "$@"
    ;;
  problems)
    [ $# -eq 0 ] || { usage >&2; exit 2; }
    need_key
    authorized_get "$base_url/api/v1/incidents?format=text"
    ;;
  alerts)
    need_key
    part install.sh && part spooky-inbox.sh && part SKILL.md || exit 1
    (SPOOKY_API_KEY=$key; export SPOOKY_API_KEY; exec sh "$here/agent-inbox/install.sh" "$@")
    ;;
  fixer)
    need_key
    part spooky-fixer.sh && part install.sh || exit 1
    (SPOOKY_API_KEY=$key; export SPOOKY_API_KEY; sh "$here/agent-inbox/spooky-fixer.sh" --setup --yes "$@") || exit $?
    printf 'Hand the start line above to your human.\n'
    ;;
  help|-h|--help)
    [ $# -eq 0 ] || { usage >&2; exit 2; }
    usage
    ;;
  *)
    printf 'Unknown command: %s\n' "$command" >&2
    usage >&2
    exit 2
    ;;
esac
