/**
 * Closed-loop fixes for the homepage e2e (home-closed-loop.spec.ts). The harness writes them right after the migrations,
 * before `next build` starts, so the build's cached read of the fix feed already holds them. Seeded in the spec instead,
 * the cached empty read had to expire first (a 30 to 60 s wait, twice).
 */
import type { Pool } from "@neondatabase/serverless";

/** One opted-in account (created after the feed default date) with seven closed-loop fixes, written the way the app stores them. */
export async function seedClosedLoops(pool: Pool): Promise<void> {
  const id = "e2e-home-closed-loop-user";
  await pool.query(`insert into "user" (id, name, email, email_verified) values ($1, 'E2E fix feed', 'e2e-home-feed@example.com', true) on conflict do nothing`, [id]);
  const fix = { at: "2026-12-09T10:00:00.000Z", what: "Deploy failed", minutes: 10, agent: true, checked: true };
  await pool.query(`insert into events (id, user_id, name, properties) values ('00000000-0000-4000-8000-0000000000e2', $1, 'public_feed.fix', $2) on conflict (id) do nothing`, [id, JSON.stringify({ key: `${fix.at}|${fix.what}|${fix.minutes}`, ...fix })]);
  // Six more closed loops older than the first unfiltered page: stored with no steps (as rows stored before the steps existed),
  // then the steps added as flags rows. 55 newer fixes with no steps push the six past page 1 (limit 50).
  const row = (kind: string, n: number, at: string, extra: object) => {
    const f = { at, what: "Scheduled job went quiet", minutes: 10 + n };
    return pool.query(`insert into events (id, user_id, name, properties) values ($1, $2, $3, $4) on conflict (id) do nothing`, [`00000000-0000-4000-8000-${kind}${String(n).padStart(8, "0")}`, id, kind === "0e2a" ? "public_feed.fix_flags" : "public_feed.fix", JSON.stringify({ key: `${at}|${f.what}|${f.minutes}`, ...f, ...extra })]);
  };
  for (let n = 1; n <= 6; n++) {
    const at = `2026-12-0${n}T10:00:00.000Z`;
    await row("0e2b", n, at, {});
    await row("0e2a", n, at, { agent: true, checked: true });
  }
  for (let n = 1; n <= 55; n++) await row("0e2c", n, `2026-12-08T${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}:00.000Z`, {});
}
