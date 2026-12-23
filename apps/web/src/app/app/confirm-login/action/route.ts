import { and, eq, gt, sql } from "drizzle-orm";
import { NextResponse, connection } from "next/server";
import { getDb, schema } from "@/db";
import { getAuth } from "@/lib/auth";
import { appUrl } from "@/lib/env";
import { PENDING_LOGIN_COOKIE, openPending, pendingCookieOptions, readPending } from "@/lib/pending-login";
import { saveConnection } from "@/lib/connections";
import { auditInsert } from "@/lib/audit";
import { startSync } from "@/lib/sync";
import type { ExchangedIdentity } from "@/lib/connect";
import { track } from "@/lib/analytics/server";

function pendingCookie(req: Request) {
  const raw = req.headers.get("cookie")?.split(/;\s*/).find((part) => part.startsWith(`${PENDING_LOGIN_COOKIE}=`))?.slice(PENDING_LOGIN_COOKIE.length + 1);
  return raw ? decodeURIComponent(raw) : undefined;
}

export async function GET(req: Request) {
  await connection();
  // A cross-site navigation must not cancel a usable confirmation.
  const pending = readPending(pendingCookie(req));
  if (pending && pending.expiresAt <= Date.now()) {
    try { await getDb().delete(schema.verification).where(eq(schema.verification.id, pending.id)); }
    catch { console.error("[pending-login] clear failed"); }
  }
  const response = NextResponse.redirect(new URL("/login-message", appUrl()));
  if (!pending || pending.expiresAt <= Date.now()) response.cookies.delete({ name: PENDING_LOGIN_COOKIE, path: pendingCookieOptions.path });
  return response;
}

export async function POST(req: Request) {
  await connection();
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  if (origin !== new URL(appUrl()).origin || (site && site !== "same-origin")) return new Response("Use the Spooky page.", { status: 403 });
  const sealed = pendingCookie(req);
  const pending = openPending(sealed);
  const record = readPending(sealed);
  let session;
  try { session = await getAuth().api.getSession({ headers: req.headers, query: { disableCookieCache: true } }); }
  catch { console.error("[pending-login] session lookup failed"); return new Response("Login unavailable. Try again from Settings.", { status: 503 }); }
  const form = await req.formData();
  const choice = form.get("choice");
  const result = (path: string) => {
    const response = NextResponse.redirect(new URL(path, appUrl()), 303);
    response.cookies.delete({ name: PENDING_LOGIN_COOKIE, path: pendingCookieOptions.path });
    return response;
  };
  // The buttons act only on the login their page showed. A newer one in this browser is shown instead.
  if (record && form.get("login") !== record.id) return NextResponse.redirect(new URL("/app/confirm-login", appUrl()), 303);
  if (choice === "cancel") {
    if (record && session && record.userId === session.user.id && record.sessionId === session.session.id) {
      try { await getDb().delete(schema.verification).where(and(eq(schema.verification.id, record.id), eq(schema.verification.value, JSON.stringify({ userId: record.userId, sessionId: record.sessionId })))); }
      catch { console.error("[pending-login] cancel failed"); return new Response("Login unavailable. Try again from Settings.", { status: 503 }); }
    }
    return result("/app/settings");
  }
  if (choice !== "add" || !pending || !session || pending.userId !== session.user.id || pending.sessionId !== session.session.id) {
    return result("/app/confirm-login?message=unavailable");
  }
  let connectionRow: Awaited<ReturnType<typeof saveConnection>> | undefined;
  let added = false;
  try {
    const db = getDb();
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`login:${pending.provider}:${pending.accountId}`}, 0))`);
      const [owner] = await tx.select({ userId: schema.account.userId }).from(schema.account)
        .where(and(eq(schema.account.providerId, pending.provider), eq(schema.account.accountId, pending.accountId))).limit(1);
      if (owner) return;
      const consumed = await tx.delete(schema.verification).where(and(
        eq(schema.verification.id, pending.id), eq(schema.verification.identifier, `pending-login:${pending.id}`),
        eq(schema.verification.value, JSON.stringify({ userId: session.user.id, sessionId: session.session.id })),
        gt(schema.verification.expiresAt, new Date()),
      )).returning({ id: schema.verification.id });
      if (consumed.length !== 1) return;
      if (pending.mailbox) {
        const mailbox = pending.mailbox as ExchangedIdentity;
        connectionRow = await saveConnection({ userId: session.user.id, provider: "gmail", ...mailbox,
          externalAccountId: pending.mailboxAccountIsDisplay ? mailbox.display : mailbox.externalAccountId,
          actor: `user:${session.user.id}` }, tx);
        const email = pending.emailIsDisplay ? mailbox.display : pending.email || null;
        await tx.insert(schema.account).values({ id: crypto.randomUUID(), userId: session.user.id, providerId: "google",
          accountId: pending.accountId, scope: "openid email", label: email });
        await auditInsert({ actor: `user:${session.user.id}`, userId: session.user.id, action: "identity.linked",
          target: `google:${pending.accountId}`, after: { provider: "google", email } }, tx);
      } else {
        const account = pending.account as typeof schema.account.$inferInsert;
        await tx.insert(schema.account).values({ ...account, userId: session.user.id, providerId: pending.provider,
          accountId: pending.accountId, id: crypto.randomUUID(),
          createdAt: account.createdAt ? new Date(account.createdAt) : new Date(),
          updatedAt: account.updatedAt ? new Date(account.updatedAt) : new Date(),
          accessTokenExpiresAt: account.accessTokenExpiresAt ? new Date(account.accessTokenExpiresAt) : null,
          refreshTokenExpiresAt: account.refreshTokenExpiresAt ? new Date(account.refreshTokenExpiresAt) : null });
      }
      added = true;
    });
  } catch {
    console.error("[pending-login] add failed");
    return new Response("Login unavailable. Try again from Settings.", { status: 503 });
  }
  if (!added) return result("/app/confirm-login?message=unavailable");
  if (connectionRow) {
    try { await track(session.user.id, "consent_granted", { provider: "gmail", connection_id: connectionRow.id }); }
    catch { console.error("[pending-login] tracking failed"); }
    try { await startSync(connectionRow, `user:${session.user.id}`); }
    catch { console.error("[pending-login] first sync failed"); }
    return result(`${pending.destination}?connected=gmail`);
  }
  return result(pending.destination);
}
