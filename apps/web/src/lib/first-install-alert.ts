/**
 * The compensating check for the first-run auto-watch: on the first real outside install, one alert to the house fixer
 * through Spooky's own check-in path (src/lib/own-checkins.ts), saying whether the jobs watched match the crons Vercel listed.
 * Counts only: no user id, email, project name or path leaves this file. Once ever: a system_heartbeats row, whose name is its primary key, claimed before the ping and released if the ping could not be sent.
 * "Outside" means not an admin account (SP_ADMIN_EMAILS, verified: the house) and not an e2e account (SPOOKY_E2E=1, or the e2e address).
 * The house needs a check-in named FIRST_INSTALL_CHECKIN_NAME on an admin account; without one the ping is skipped with a warning and the once is not used up.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isAdminUser } from "@/lib/admin";
import { FIRST_RUN_AUTOWATCH_ROLLOUT, type FirstRunRollout } from "@/lib/first-run-rollout";
import { readFirstRunWatched } from "@/lib/first-run-autowatch";
import { pingOwnCheckin } from "@/lib/own-checkins";

export const FIRST_INSTALL_CHECKIN_NAME = "First outside install: watched jobs match the crons Vercel listed";
const ONCE_ROW = "first-outside-install";
const E2E_DOMAIN = "@e2e.spookyparticles.test";

/** Pure: the whole alert body. Two numbers and a verdict. */
export function firstInstallBody(watched: number, listed: number): string {
  return `First outside install: watched ${watched} of ${listed} crons listed. ${watched === listed ? "Match." : "No match."}`;
}

export async function alertFirstOutsideInstall(input: { userId: string; listed: number; nowMs?: number }, rollout: FirstRunRollout = FIRST_RUN_AUTOWATCH_ROLLOUT): Promise<"sent" | "not_outside" | "already" | "no_checkin"> {
  const nowMs = input.nowMs ?? Date.now();
  // Under the test rollout only +spookytest accounts get here, and a test account is not the first outside install.
  if (rollout === "test" || process.env.SPOOKY_E2E === "1") return "not_outside";
  const db = getDb();
  const [person] = await db.select({ email: schema.user.email, emailVerified: schema.user.emailVerified }).from(schema.user).where(eq(schema.user.id, input.userId)).limit(1);
  if (!person || isAdminUser(person) || person.email.toLowerCase().endsWith(E2E_DOMAIN)) return "not_outside";
  const [claimed] = await db.insert(schema.systemHeartbeats).values({ name: ONCE_ROW, lastRunAt: new Date(nowMs), lastOk: true, detail: "sent" })
    .onConflictDoNothing({ target: schema.systemHeartbeats.name }).returning({ name: schema.systemHeartbeats.name });
  if (!claimed) return "already";
  const { count } = await readFirstRunWatched(input.userId);
  // A match is an ok ping, read from the check-in's history; a mismatch is a fail ping, which pages the house fixer.
  const pinged = await pingOwnCheckin(FIRST_INSTALL_CHECKIN_NAME, count === input.listed, firstInstallBody(count, input.listed), nowMs);
  if (!pinged) {
    // No house check-in, or it refused: release the claim so the next outside install tries again.
    await db.delete(schema.systemHeartbeats).where(eq(schema.systemHeartbeats.name, ONCE_ROW));
    return "no_checkin";
  }
  return "sent";
}
