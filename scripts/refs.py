"""Outside people per ref tag since 2026-12-08: sign-ups, check-in creators, connected projects.

Read-only. Same read-only login and house-pattern file as the CEO's goal.py (Mac keychain item
"spooky-db-readonly-url", ~/.config/spooky/house-patterns). Prints counts only, three lines
(h2, h7, cli). No names, no emails, nothing logged or written.

Where ref is stored: user_refs.ref (first link tag per user, set at sign-up) and
usage_events.ref. A person counts under the tag in user_refs.
Run: python3 -I scripts/refs.py
"""
import os
import subprocess
import sys
from urllib.parse import parse_qs, unquote, urlsplit

PSQL = "/opt/homebrew/opt/postgresql@15/bin/psql"
PATTERNS = os.path.expanduser("~/.config/spooky/house-patterns")
SINCE = "2026-12-08"
TAGS = ("h2", "h7", "cli")


def house_clause(pats):
    return " or ".join("u.email ilike '" + p.replace("'", "''") + "'" for p in pats) or "false"


def build_sql(pats, tags=TAGS, since=SINCE):
    tag_list = ", ".join("'" + t.replace("'", "''") + "'" for t in tags)
    return f"""
with t(ref) as (values {", ".join("('" + x.replace("'", "''") + "')" for x in tags)}),
cohort as (
  select r.ref, u.id from user_refs r join "user" u on u.id = r.user_id
  where r.ref in ({tag_list}) and u.created_at >= '{since}'::timestamptz and not ({house_clause(pats)})
)
select t.ref,
  (select count(*) from cohort c where c.ref = t.ref),
  (select count(distinct j.user_id) from checkin_jobs j join cohort c on c.id = j.user_id where c.ref = t.ref),
  (select count(distinct (j.user_id, coalesce(j.project, j.name))) from checkin_jobs j
     join cohort c on c.id = j.user_id where c.ref = t.ref and j.last_ping_at is not null)
from t order by array_position(array[{tag_list}], t.ref)
"""


def format_rows(out):
    lines = []
    for row in out.strip().splitlines():
        ref, signups, installs, projects = row.split("|")
        lines.append(f"{ref}: {signups} outside sign-ups | {installs} created a check-in | {projects} connected projects (pinged) | since {SINCE}")
    return lines


def pg_env(url):
    """Split the DB URL into libpq env vars, so the password never appears in argv (visible in ps)."""
    u = urlsplit(url)
    env = {
        "PGHOST": u.hostname or "",
        "PGPORT": str(u.port or 5432),
        "PGUSER": unquote(u.username or ""),
        "PGPASSWORD": unquote(u.password or ""),
        "PGDATABASE": unquote(u.path.lstrip("/")),
        "PGSSLMODE": (parse_qs(u.query).get("sslmode") or ["require"])[0],
        "PGCONNECT_TIMEOUT": "10",
        "PGOPTIONS": "-c default_transaction_read_only=on",
    }
    return env


def main() -> int:
    url = subprocess.run(["security", "find-generic-password", "-s", "spooky-db-readonly-url", "-w"],
                         capture_output=True, text=True).stdout.strip()
    if not url:
        print("unavailable: read-only login missing from keychain", file=sys.stderr)
        return 1
    try:
        pats = [p.strip() for p in open(PATTERNS) if p.strip()]
    except OSError:
        print(f"unavailable: house-patterns file missing or unreadable ({PATTERNS}); refusing to count house accounts as outside", file=sys.stderr)
        return 1
    env = dict(os.environ, **pg_env(url))
    r = subprocess.run([PSQL, "-At", "-F", "|"], input=build_sql(pats),
                       capture_output=True, text=True, env=env, timeout=30)
    if r.returncode != 0 or not r.stdout.strip():
        print("unavailable: query failed", file=sys.stderr)
        return 1
    print("\n".join(format_rows(r.stdout)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
