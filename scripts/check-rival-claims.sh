#!/usr/bin/env bash
# Re-check every rival claim on /cronitor-alternative against the rival's own public page.
# Reads apps/web/src/app/cronitor-alternative/rival-facts.json ({id, claim, url, needle, fetched_at}),
# curls each URL (unauthenticated GET, no token, no cookies) and fails if a needle is not in the raw page.
# Needle match is a case-insensitive fixed string after runs of whitespace are collapsed to one space on both sides,
# so a needle can span lines (a plan name and its price). A claim whose needle is missing must be dropped from the page.
# Fails on a failed fetch, on any missing needle, and on a facts file with zero claims.
#   bash scripts/check-rival-claims.sh [facts.json]
set -u
here=$(cd "$(dirname "$0")" && pwd)
facts=${1:-$here/../apps/web/src/app/cronitor-alternative/rival-facts.json}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
rows=$(node -e '
  const f = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  for (const x of f) console.log([x.id, x.url, x.needle, x.fetched_at].join("\t"));
' "$facts") || { echo "cannot read $facts" >&2; exit 2; }
has_needle() { # file needle
  node -e '
    const norm = (s) => s.replace(/\s+/g, " ").toLowerCase();
    const page = norm(require("fs").readFileSync(process.argv[1], "utf8"));
    process.exit(page.includes(norm(process.argv[2])) ? 0 : 1);
  ' "$1" "$2"
}
n=0
while IFS=$'\t' read -r id url needle fetched; do
  [ -n "$id" ] || continue
  n=$((n + 1))
  page="$tmp/$id.html"
  if ! curl -sSLf -m 30 -A "Mozilla/5.0 (compatible; spooky-claim-check)" -o "$page" "$url" 2>"$tmp/err"; then
    echo "FAIL $id: could not fetch $url ($(tr '\n' ' ' < "$tmp/err"))"
    fail=$((fail + 1))
  elif has_needle "$page" "$needle"; then
    echo "ok   $id: found needle at $url (fetched_at $fetched)"
  else
    echo "FAIL $id: needle not found at $url: $needle"
    fail=$((fail + 1))
  fi
done <<< "$rows"
echo "checked $n claims, $fail failed"
[ "$n" -gt 0 ] && [ "$fail" -eq 0 ]
