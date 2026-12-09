#!/bin/sh
set -eu

cd "$(dirname "$0")/../apps/web"
if ! rows=$(npm run -s db:ro -- "select
  properties->>'day' as day,
  properties->'prod'->'ours' as prod_ours,
  properties->'prod'->'outside' as prod_outside,
  properties->'dev'->'ours' as dev_ours,
  properties->'dev'->'outside' as dev_outside
from events
where name = 'north_star'
order by created_at desc
limit 14" 2>/dev/null); then
  printf '%s\n' 'north-star: database read failed' >&2
  exit 1
fi

printf '%s\n' "$rows" | jq -r '.[] | "\(.day) prod ours \(.prod_ours.working)/\(.prod_ours.watched) outside \(.prod_outside.working)/\(.prod_outside.watched) | dev ours \(.dev_ours.working)/\(.dev_ours.watched) outside \(.dev_outside.working)/\(.dev_outside.watched)"'
