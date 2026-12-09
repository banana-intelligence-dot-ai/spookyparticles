#!/usr/bin/env bash
# Runs the pg_cron snippet from the /supabase-pg-cron-job-failed-silently page against a throwaway
# Postgres cluster with real pg_cron scheduled runs. Needs Homebrew: brew install postgresql@18 pg_cron
# pg_net and Vault are not available in Homebrew, so net.http_get and the vault schema are stubs.
# Usage: apps/web/scripts/pgcron-snippet-test.sh   (run from anywhere)
set -euo pipefail
export LC_ALL=en_US.UTF-8 # postgres refuses to start under an unset or invalid locale (seen over ssh)

SNIPPET="$(cd "$(dirname "$0")/.." && pwd)/src/app/supabase-pg-cron-job-failed-silently/snippet.sql"
PG_FORMULA="${PG_FORMULA:-postgresql@18}"
BIN="$(brew --prefix "$PG_FORMULA")/bin"
PORT="${PGPORT_TEST:-54329}"
WORK="$(mktemp -d /tmp/pgcron.XXXXXX)" # short path: unix sockets cap near 100 chars
PSQL=("$BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$WORK" -p "$PORT" -U postgres -d postgres -At)

cleanup() { [ "$?" = 0 ] || tail -20 "$WORK/log" 2>/dev/null; "$BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

"$BIN/postgres" --version
"$BIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
"$BIN/pg_ctl" -D "$WORK/data" -w -l "$WORK/log" start -o \
  "-p $PORT -k $WORK -c listen_addresses='' -c shared_preload_libraries=pg_cron -c cron.database_name=postgres -c cron.host=$WORK"

"${PSQL[@]}" <<'SQL'
create extension pg_cron;
create schema net;
create table net.pings (id bigserial primary key, url text not null);
create function net.http_get(url text) returns bigint language sql
  as $$ insert into net.pings (url) values (url) returning id $$;
-- Supabase Vault stub with the names the snippet uses: vault.create_secret, vault.decrypted_secrets.
create schema vault;
create table vault.secrets (name text unique, secret text);
create function vault.create_secret(new_secret text, new_name text default null) returns uuid language sql
  as $$ insert into vault.secrets values (new_name, new_secret) returning gen_random_uuid() $$;
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create table sessions (id int, expires_at timestamptz);
insert into sessions values (1, now() - interval '1 day');
SQL

run_case() { # $1 label, then wait for one finished run, then stop the schedule
  "${PSQL[@]}" -f "$SNIPPET" >/dev/null
  "${PSQL[@]}" -c "update cron.job set schedule = '1 seconds' where jobname = 'nightly-cleanup'"
  for _ in $(seq 1 150); do
    [ "$("${PSQL[@]}" -c "select count(*) from cron.job_run_details where status in ('succeeded','failed')")" -ge 1 ] && break
    sleep 0.2
  done
  "${PSQL[@]}" -c "select cron.unschedule('nightly-cleanup')" >/dev/null
  sleep 1.5
}

fail() { echo "FAIL: $1"; exit 1; }

echo "== case (a): job SQL succeeds"
run_case a
status=$("${PSQL[@]}" -c "select status from cron.job_run_details order by runid limit 1")
runs=$("${PSQL[@]}" -c "select count(*) from cron.job_run_details where status = 'succeeded'")
pings=$("${PSQL[@]}" -c "select count(*) from net.pings")
echo "status=$status succeeded_runs=$runs ping_rows=$pings"
[ "$status" = succeeded ] && [ "$runs" -ge 1 ] && [ "$pings" = "$runs" ] || fail "expected one ping per succeeded run"
[ "$("${PSQL[@]}" -c "select url from net.pings limit 1")" = "https://spookyparticles.com/api/ping/YOUR_TOKEN" ] || fail "wrong url"
echo "PASS (a): $pings ping row(s) for $runs succeeded run(s)"

echo "== case (b): job SQL errors"
"${PSQL[@]}" -c "truncate net.pings; truncate vault.secrets; truncate cron.job_run_details; alter table sessions rename column expires_at to expired_at"
run_case b
failed=$("${PSQL[@]}" -c "select count(*) from cron.job_run_details where status = 'failed'")
ok=$("${PSQL[@]}" -c "select count(*) from cron.job_run_details where status = 'succeeded'")
pings=$("${PSQL[@]}" -c "select count(*) from net.pings")
msg=$("${PSQL[@]}" -c "select return_message from cron.job_run_details where status = 'failed' limit 1")
echo "failed_runs=$failed succeeded_runs=$ok ping_rows=$pings message=$msg"
[ "$failed" -ge 1 ] && [ "$ok" = 0 ] && [ "$pings" = 0 ] || fail "expected failed runs and no ping rows"
echo "PASS (b): no ping rows, cron.job_run_details status failed"
echo "ALL PASS"
