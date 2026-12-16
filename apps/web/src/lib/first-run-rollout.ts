/**
 * The dark-launch gate for the first-run auto-watch. "test": only accounts whose verified sign-in address has a local part
 * ending in "+spookytest" (case-insensitive) get the new flow: the watched-cron identity, the "N jobs now watched" screen, the
 * event, and the first-outside-install alert. Everyone else gets exactly the flow from before. "all" is a one-line change here.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";

export type FirstRunRollout = "test" | "all";
export const FIRST_RUN_AUTOWATCH_ROLLOUT: FirstRunRollout = "test";

const TEST_SUFFIX = "+spookytest";

type Candidate = { email?: string | null; emailVerified?: boolean | null } | null | undefined;

/** Pure: is the first-run flow on for this account? */
export function firstRunEnabled(user: Candidate, rollout: FirstRunRollout = FIRST_RUN_AUTOWATCH_ROLLOUT): boolean {
  if (rollout === "all") return true;
  if (!user || user.emailVerified !== true || typeof user.email !== "string") return false;
  return user.email.split("@")[0].trim().toLowerCase().endsWith(TEST_SUFFIX);
}

/** Same, by user id. False for an unknown account. */
export async function firstRunEnabledFor(userId: string, rollout: FirstRunRollout = FIRST_RUN_AUTOWATCH_ROLLOUT): Promise<boolean> {
  if (rollout === "all") return true;
  const [u] = await getDb().select({ email: schema.user.email, emailVerified: schema.user.emailVerified }).from(schema.user).where(eq(schema.user.id, userId)).limit(1);
  return firstRunEnabled(u, rollout);
}
