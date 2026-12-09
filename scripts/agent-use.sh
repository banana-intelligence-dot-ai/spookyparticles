#!/bin/sh
set -eu

cd "$(dirname "$0")/../apps/web"
if ! rows=$(npm run -s db:ro -- "with counts as (
  select
    to_char(created_at at time zone 'America/Los_Angeles', 'YYYY-MM-DD') as day,
    coalesce(props->>'who', 'before split') as who,
    coalesce(props->>'door', 'unknown') as door,
    coalesce(props->>'agent', 'unknown') as agent,
    count(*)::int as count
  from usage_events
  where event = 'agent_use'
    and created_at >= (
      date_trunc('day', now() at time zone 'America/Los_Angeles') - interval '13 days'
    ) at time zone 'America/Los_Angeles'
  group by 1, 2, 3, 4
)
select day, who, door, agent, count
from counts
order by case who
    when 'outside' then 0
    when 'ours' then 1
    when 'unknown' then 2
    when 'before split' then 3
    else 4
  end,
  day desc, door, agent" 2>/dev/null); then
  printf '%s\n' 'agent-use: database read failed' >&2
  exit 1
fi

printf '%s\n' "$rows" | jq -r '.[] | "\(.day) \(.who) \(.door) \(.agent) \(.count)"'
