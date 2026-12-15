/**
 * #102's metric: how many notices reach people. For each of the last 14 days: accounts, sent,
 * suppressed (payload.suppressed), and average and max sent per account. Then suppressed by kind,
 * so a needs_you kind showing up there is seen at once. Read-only through the agent login, as
 * scripts/db-ro.ts. Prints counts only: never a user id, email or address.
 *
 * From apps/web:  node --import tsx scripts/notify-count.ts
 * Success: sent per account per day falls 80% or more from the Dec 8 baseline (26.2).
 */
import { execFileSync } from "node:child_process";
import { neon } from "@neondatabase/serverless";

export const BASELINE_PER_ACCOUNT_DAY = 26.2;

export const DAILY_SQL = `with per as (
  select (created_at at time zone 'UTC')::date as day, user_id,
    count(*) filter (where sent_at is not null) as sent,
    count(*) filter (where payload ? 'suppressed') as suppressed
  from alerts where created_at >= now() - interval '14 days' group by 1, 2)
select day::text as day, count(*)::int as accounts, sum(sent)::int as sent, sum(suppressed)::int as suppressed, max(sent)::int as max_sent
from per group by day order by day`;

export const SUPPRESSED_BY_KIND_SQL = `select kind, count(*)::int as n from alerts
where created_at >= now() - interval '14 days' and payload ? 'suppressed' group by kind order by n desc`;

export type DayRow = { day: string; accounts: number; sent: number; suppressed: number; max_sent: number };

/** Pure: the printed report. Only the fields named here can ever be printed. */
export function report(days: DayRow[], byKind: { kind: string; n: number }[]): string {
  const lines = ["day         accounts  sent  suppressed  avg/account  max/account"];
  let sent = 0;
  let accountDays = 0;
  for (const d of days) {
    const avg = d.accounts ? d.sent / d.accounts : 0;
    sent += d.sent;
    accountDays += d.accounts;
    lines.push(`${String(d.day).slice(0, 10).padEnd(12)}${String(Number(d.accounts)).padStart(8)}${String(Number(d.sent)).padStart(6)}${String(Number(d.suppressed)).padStart(12)}${avg.toFixed(1).padStart(13)}${String(Number(d.max_sent)).padStart(13)}`);
  }
  const overall = accountDays ? sent / accountDays : 0;
  const drop = BASELINE_PER_ACCOUNT_DAY ? 1 - overall / BASELINE_PER_ACCOUNT_DAY : 0;
  lines.push("", `sent per account per day: ${overall.toFixed(1)} (baseline ${BASELINE_PER_ACCOUNT_DAY}, ${drop >= 0 ? "down" : "up"} ${Math.abs(drop * 100).toFixed(0)}%, goal down 80%)`);
  lines.push("suppressed by kind: " + (byKind.length ? byKind.map((k) => `${String(k.kind).replace(/[^a-z_]/g, "")} ${Number(k.n)}`).join(", ") : "none"));
  return lines.join("\n");
}

async function main() {
  let url: string;
  try {
    url = execFileSync("security", ["find-generic-password", "-s", "spooky-db-readonly-url", "-w"], { encoding: "utf8" }).trim();
  } catch {
    console.error("No read-only login in the keychain. Create it: node --env-file-if-exists=.env.local --import tsx scripts/db-readonly-role.ts");
    process.exit(1);
  }
  const sql = neon(url);
  try {
    const days = (await sql.query(DAILY_SQL)) as DayRow[];
    const byKind = (await sql.query(SUPPRESSED_BY_KIND_SQL)) as { kind: string; n: number }[];
    console.log(report(days, byKind));
  } catch (e) {
    console.error(String((e as Error)?.message ?? e).replace(/postgres(ql)?:\/\/\S+/g, "[url]"));
    process.exit(1);
  }
}

if (process.argv[1]?.endsWith("notify-count.ts")) void main();
