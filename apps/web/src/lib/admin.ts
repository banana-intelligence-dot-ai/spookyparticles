/**
 * Who is an admin, decided in one place. An admin is a user whose email is on SP_ADMIN_EMAILS and whose
 * provider said that email is verified. A stranger who signs in with an unverified copy of an admin's
 * address is never an admin: GitHub can return an unverified primary email.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";

/** SP_ADMIN_EMAILS, a comma-separated list, lower-cased. Empty means nobody. */
export function adminEmails(): string[] {
  return (process.env.SP_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

export type AdminCandidate = { email?: string | null; emailVerified?: boolean | null } | null | undefined;

/** Pure: on the list and verified. Anything short of emailVerified === true is not an admin. */
export function isAdminUser(user: AdminCandidate, emails: string[] = adminEmails()): boolean {
  if (!user || user.emailVerified !== true || typeof user.email !== "string") return false;
  return emails.includes(user.email.trim().toLowerCase());
}

/** The admin accounts' ids. Verified in SQL and again through isAdminUser. */
export async function adminUserIds(): Promise<string[]> {
  const emails = adminEmails();
  if (!emails.length) return [];
  const rows = await getDb()
    .select({ id: schema.user.id, email: schema.user.email, emailVerified: schema.user.emailVerified })
    .from(schema.user)
    .where(and(inArray(sql<string>`lower(${schema.user.email})`, emails), eq(schema.user.emailVerified, true)));
  return rows.filter((r) => isAdminUser(r, emails)).map((r) => r.id);
}

/** One user by id. */
export async function isAdminId(userId: string): Promise<boolean> {
  const emails = adminEmails();
  if (!emails.length) return false;
  const [u] = await getDb()
    .select({ email: schema.user.email, emailVerified: schema.user.emailVerified })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return isAdminUser(u, emails);
}
