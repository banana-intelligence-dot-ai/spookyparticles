import { defineRequestState } from "@better-auth/core/context";
import { getAuthoritativeSessionFromCtx, getOAuthState } from "better-auth/api";
import { and, eq, gt, like, or } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { openPendingLogin, randomToken, sealPendingLogin } from "./crypto";

const pendingInfo = defineRequestState(() => ({ name: "", email: "" }));
export const PENDING_LOGIN_COOKIE = "sp_pending_login";
const TEN_MINUTES = 600_000;
const PREFIX = "pending-login:";
export const pendingCookieOptions = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/app/confirm-login", maxAge: 600 };

export type Pending = {
  id: string; userId: string; sessionId: string; provider: string; accountId: string;
  name: string; email: string; emailIsDisplay?: boolean; destination: string; expiresAt: number;
  account?: Record<string, unknown>; mailbox?: object; mailboxAccountIsDisplay?: boolean;
};

export function pendingCookieSize(sealed: string, nextResponse = false): number {
  // Better Auth's callback emits Max-Age; NextResponse also emits Expires.
  const expires = nextResponse ? `Expires=${new Date(Date.now() + pendingCookieOptions.maxAge * 1000).toUTCString()}; ` : "";
  const line = `${PENDING_LOGIN_COOKIE}=${encodeURIComponent(sealed)}; Path=${pendingCookieOptions.path}; `
    + expires + `Max-Age=${pendingCookieOptions.maxAge}; Secure; HttpOnly; SameSite=lax`;
  return Buffer.byteLength(line, "utf8");
}

function sealWithinLimit(payload: Pending, nextResponse = false): string | null {
  const sealed = sealPendingLogin(JSON.stringify(payload));
  return pendingCookieSize(sealed, nextResponse) <= 4096 ? sealed : null;
}

export async function rememberLoginInfo(user: Record<string, unknown>) {
  await pendingInfo.set({ name: typeof user.name === "string" ? user.name : "", email: typeof user.email === "string" ? user.email : "" });
}

function safeDestination(value: string | undefined) {
  if (!value) return "/app/settings";
  const path = new URL(value, "https://spookyparticles.com").pathname;
  return path === "/app" || path === "/app/settings" ? path : "/app/settings";
}

/** One waiting login per session: a new one replaces the one before it. */
async function savePendingRecord(payload: Pending) {
  const value = JSON.stringify({ userId: payload.userId, sessionId: payload.sessionId });
  await getDb().delete(schema.verification)
    .where(and(eq(schema.verification.value, value), like(schema.verification.identifier, `${PREFIX}%`)));
  await getDb().insert(schema.verification).values({
    id: payload.id, identifier: `${PREFIX}${payload.id}`, value, expiresAt: new Date(payload.expiresAt),
  });
}

export async function holdAuthLogin(account: Record<string, unknown>, context: Parameters<typeof getAuthoritativeSessionFromCtx>[0]) {
  const state = await getOAuthState();
  if (!state?.link) return;
  let session;
  try { session = await getAuthoritativeSessionFromCtx(context); }
  catch { console.error("[pending-login] session lookup failed"); throw context.redirect("/login-message"); }
  const startedSession = state.serverContext?.linkSessionId;
  if (!session || session.user.id !== state.link.userId || session.session.id !== startedSession) {
    throw context.redirect("/login-message");
  }
  const info = await pendingInfo.get();
  const payload: Pending = {
    id: randomToken(24), userId: session.user.id, sessionId: session.session.id,
    provider: String(account.providerId), accountId: String(account.accountId),
    name: info.name, email: info.email, destination: safeDestination(state.callbackURL),
    expiresAt: Date.now() + TEN_MINUTES,
    account: Object.fromEntries(Object.entries(account).filter(([key]) => !["id", "userId", "providerId", "accountId"].includes(key))),
  };
  const sealed = sealWithinLimit(payload);
  if (!sealed) throw context.redirect("/login-message?message=cookie_too_large");
  try {
    await savePendingRecord(payload);
  } catch {
    console.error("[pending-login] save failed");
    throw context.redirect("/login-message");
  }
  context.setCookie(PENDING_LOGIN_COOKIE, sealed, pendingCookieOptions);
  throw context.redirect("/app/confirm-login");
}

export async function prepareGmailLogin(input: {
  userId: string; sessionId: string; accountId: string; email: string; next: string; mailbox: { display: string };
}) {
  const payload: Pending = {
    id: randomToken(24), userId: input.userId, sessionId: input.sessionId,
    provider: "google", accountId: input.accountId, name: "",
    email: input.email === input.mailbox.display ? "" : input.email,
    emailIsDisplay: Boolean(input.email && input.email === input.mailbox.display),
    destination: input.next, expiresAt: Date.now() + TEN_MINUTES,
    mailboxAccountIsDisplay: (input.mailbox as { externalAccountId?: string }).externalAccountId === input.mailbox.display,
    mailbox: Object.fromEntries(Object.entries(input.mailbox).filter(([key]) =>
      key !== "identity" && !(key === "externalAccountId" && (input.mailbox as { externalAccountId?: string }).externalAccountId === input.mailbox.display))),
  };
  const sealed = sealWithinLimit(payload, true);
  if (!sealed) return null;
  try {
    await savePendingRecord(payload);
  } catch {
    console.error("[pending-login] save failed");
    throw new Error("pending_save_failed");
  }
  return sealed;
}

export function readPending(cookie: string | undefined): Pending | null {
  if (!cookie) return null;
  try {
    const pending = JSON.parse(openPendingLogin(cookie)) as Pending;
    if (!pending.id || !pending.userId || !pending.sessionId || !pending.accountId || !pending.provider) return null;
    return pending;
  } catch { return null; }
}

export function openPending(cookie: string | undefined): Pending | null {
  const pending = readPending(cookie);
  return pending && Date.now() < pending.expiresAt ? pending : null;
}

export async function pendingIsCurrent(pending: Pending, userId: string, sessionId: string) {
  if (pending.userId !== userId || pending.sessionId !== sessionId) return false;
  const [row] = await getDb().select({ id: schema.verification.id }).from(schema.verification)
    .where(and(eq(schema.verification.id, pending.id), eq(schema.verification.identifier, `${PREFIX}${pending.id}`), gt(schema.verification.expiresAt, new Date()))).limit(1);
  return Boolean(row);
}

export async function clearSessionPending(userId: string, sessionId: string) {
  await getDb().delete(schema.verification).where(and(
    eq(schema.verification.value, JSON.stringify({ userId, sessionId })),
    or(like(schema.verification.identifier, `${PREFIX}%`), like(schema.verification.identifier, "gmail-state:%")),
  ));
}
