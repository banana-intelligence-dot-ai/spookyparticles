/**
 * One person, one account, many identities.
 *
 * A person can add the Google login that owns a mailbox to the same Spooky
 * account after confirming it. Better Auth looks sign-ins up by provider and
 * provider account id, so the next "Continue with Google" opens that account.
 *
 * Only identities proven by an OAuth exchange we performed can be offered.
 */
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getAuth } from "./auth";
import { userLogin } from "./providers/github-app";

export type ProvenIdentity = { provider: "google" | "github"; accountId: string; email: string | null };


/** Decode a Google id_token's payload without a network call. It came to us straight from Google's token endpoint over TLS in exchange for our code, so the claims are trusted after an audience and issuer check. */
export function identityFromGoogleIdToken(idToken: string | undefined, clientId: string): ProvenIdentity | null {
  if (!idToken) return null;
  const parts = idToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as {
      iss?: string;
      aud?: string;
      sub?: string;
      email?: string;
      email_verified?: boolean;
      exp?: number;
    };
    if (payload.aud !== clientId) return null;
    if (payload.iss !== "https://accounts.google.com" && payload.iss !== "accounts.google.com") return null;
    if (!payload.sub) return null;
    if (payload.exp && payload.exp * 1000 < Date.now() - 300_000) return null;
    return { provider: "google", accountId: payload.sub, email: payload.email_verified ? (payload.email ?? null) : null };
  } catch {
    return null;
  }
}

/**
 * The sign-in identities on an account, for the "Ways to sign in" list. A GitHub
 * row made by Better Auth has no label; the first listing asks GitHub for the
 * login with the user's own token and keeps it, so the row reads "n8peace" and
 * not "GitHub account ···3231". Google rows are labeled when linked.
 */
export async function listSignInIdentities(userId: string) {
  const db = getDb();
  const rows = await db
    .select({ id: schema.account.id, providerId: schema.account.providerId, accountId: schema.account.accountId, label: schema.account.label, createdAt: schema.account.createdAt })
    .from(schema.account)
    .where(eq(schema.account.userId, userId));
  for (const r of rows) {
    if (r.label || r.providerId !== "github") continue;
    try {
      const t = await getAuth().api.getAccessToken({ body: { accountId: r.id, userId } });
      const login = t?.accessToken ? await userLogin(t.accessToken) : null;
      if (!login) continue;
      await db.update(schema.account).set({ label: login }).where(eq(schema.account.id, r.id));
      r.label = login;
    } catch (err) {
      console.error("[identity] github label lookup failed", (err as Error).message);
    }
  }
  return rows;
}
