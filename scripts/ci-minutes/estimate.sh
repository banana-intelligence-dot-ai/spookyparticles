#!/bin/sh
# Sums this month's billed CI minutes for one repo and prints the total.
# Billed minutes: a job with at least one step (skipped jobs have none), rounded up to the whole minute.
# Usage: estimate.sh [jobs.json]   a JSON array of jobs (test fixture). With no file, reads the repo's
#        runs and jobs through the API with GITHUB_TOKEN and GITHUB_REPOSITORY.
# Any failed or empty API reply exits non-zero. So does a month with over 1,000 runs (the API lists no more).
# Env: BUDGET (default 3000), FAIL_PERCENT (default 80). Writes minutes, status, note to $GITHUB_OUTPUT if set.
# Never prints a ping link. It does not know one.
set -eu
BUDGET="${BUDGET:-3000}"
FAIL_PERCENT="${FAIL_PERCENT:-80}"

if [ "${1:-}" ]; then
  jobs=$(cat "$1")
else
  : "${GITHUB_TOKEN:?GITHUB_TOKEN is required}" "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
  api() {
    out=$(curl -fsS --retry 3 -H "authorization: Bearer $GITHUB_TOKEN" -H "accept: application/vnd.github+json" "https://api.github.com/repos/$GITHUB_REPOSITORY/$1") \
      || { echo "estimate: API call failed: $1" >&2; exit 1; }
    [ -n "$out" ] || { echo "estimate: empty API response: $1" >&2; exit 1; }
    printf '%s' "$out"
  }
  since="$(date -u +%Y-%m)-01"
  jobs="[]"; page=1
  while :; do
    resp=$(api "actions/runs?created=%3E%3D$since&per_page=100&page=$page")
    total_count=$(printf '%s' "$resp" | jq -e '.total_count') || { echo "estimate: no total_count in runs response" >&2; exit 1; }
    if [ "$total_count" -gt 1000 ]; then
      echo "estimate: $total_count runs this month, over the 1,000 the API will list; the estimate would be wrong" >&2
      exit 1
    fi
    ids=$(printf '%s' "$resp" | jq -er '.workflow_runs | map(.id) | .[]') || ids=""
    [ -n "$ids" ] || break
    for id in $ids; do
      jresp=$(api "actions/runs/$id/jobs?filter=all&per_page=100")
      jj=$(printf '%s' "$jresp" | jq -ec '.jobs') || { echo "estimate: no jobs array for run $id" >&2; exit 1; }
      jobs=$(printf '%s' "$jobs" | jq -c --argjson j "$jj" '. + $j')
    done
    page=$((page + 1))
  done
fi

total=$(printf '%s' "$jobs" | jq '[.[]
  | select((.steps | length) > 0 and .started_at != null and .completed_at != null)
  | ((.completed_at | fromdateiso8601) - (.started_at | fromdateiso8601)) as $s
  | if $s <= 0 then 1 else (($s + 59) / 60 | floor) end] | add // 0')

commas() { echo "$1" | awk '{ n = $1; out = ""; while (length(n) > 3) { out = "," substr(n, length(n) - 2) out; n = substr(n, 1, length(n) - 3) } print n out }'; }
if [ $((total * 100)) -ge $((BUDGET * FAIL_PERCENT)) ]; then status=fail; else status=success; fi
note="$(commas "$total") of $(commas "$BUDGET") CI minutes used this month (spooky-particles only; about 95% of the org's minutes)"
echo "$note"
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  { echo "minutes=$total"; echo "status=$status"; echo "note=$note"; } >> "$GITHUB_OUTPUT"
fi
