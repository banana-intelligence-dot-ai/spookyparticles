import { and, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/db";

/** How a person signed in, from the provider ids on their Better Auth account rows. Vercel wins when there are several. */
export type SignInMethod = "vercel" | "github" | "google" | "other";

export function signInMethod(providerIds: readonly string[]): SignInMethod {
  for (const id of ["vercel", "github", "google"] as const) if (providerIds.includes(id)) return id;
  return "other";
}

/** The first screen on /app: the connect-first screen, or the normal home. */
export type HomeScreen = "connect-vercel" | "home";

/**
 * Connect-first only for someone who signed in with Vercel and has nothing yet: no connection row of any kind,
 * no job, no live API key, and the Vercel install is set up to take them. Anyone else gets the normal home, unchanged.
 */
export function homeScreen(f: { providerIds: readonly string[]; connections: number; jobs: number; keys: number; canInstall: boolean }): HomeScreen {
  return signInMethod(f.providerIds) === "vercel" && f.canInstall && f.connections === 0 && f.jobs === 0 && f.keys === 0 ? "connect-vercel" : "home";
}

/** The provider ids of this person's linked accounts. Server only. */
export async function providerIdsFor(userId: string): Promise<string[]> {
  const rows = await getDb().select({ providerId: schema.account.providerId }).from(schema.account).where(eq(schema.account.userId, userId));
  return rows.map((r) => r.providerId);
}

/** How many connection rows this person has. Server only. */
export async function connectionCountFor(userId: string): Promise<number> {
  const rows = await getDb().select({ id: schema.connections.id }).from(schema.connections).where(eq(schema.connections.userId, userId));
  return rows.length;
}

/** How many live (not revoked) API keys this person has. Server only. */
export async function liveKeyCountFor(userId: string): Promise<number> {
  const rows = await getDb().select({ id: schema.apiKeys.id }).from(schema.apiKeys).where(and(eq(schema.apiKeys.userId, userId), isNull(schema.apiKeys.revokedAt)));
  return rows.length;
}
