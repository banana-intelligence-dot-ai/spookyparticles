/**
 * Shared shape of our own connection flows (not the sign-in flow):
 * start: require a session, seal state (+ PKCE verifier) into a cookie, redirect.
 * return: verify the cookie against the same session, finish with the provider,
 * and offer a new Google login with its mailbox for confirmation.
 *
 * Gmail uses the OAuth code flow below. GitHub uses a GitHub App installation
 * (src/lib/github-connect.ts) and shares the state cookie and helpers.
 */
import { NextResponse, connection } from "next/server";
import { getAuth } from "./auth";
import { appUrl } from "./env";
import { OAUTH_COOKIE, createOAuthState, oauthCookieOptions, verifyOAuthState } from "./oauth-state";
import { track } from "./analytics/server";
import { saveConnection } from "./connections";
import type { ProvenIdentity } from "./identity";
import { startSync } from "./sync";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { PENDING_LOGIN_COOKIE, pendingCookieOptions, prepareGmailLogin } from "./pending-login";

export type ConnectProvider = "gmail" | "github";

/** In-app pages a connect flow may return to. Anything else falls back to the first. */
const NEXT_PAGES = ["/app/settings", "/app", "/app/connections"] as const;

export function safeNext(value: string | null | undefined): string {
  return NEXT_PAGES.find((p) => p === value) ?? NEXT_PAGES[0];
}

export function callbackUrl(provider: "gmail") {
  return `${appUrl()}/api/connect/${provider}/callback`;
}

export async function sessionUserId(req: Request): Promise<string | null> {
  // Request time only; these routes must never be prerendered.
  await connection();
  let s;
  try { s = await getAuth().api.getSession({ headers: req.headers }); }
  catch { console.error("[connect] session lookup failed"); return null; }
  return s?.user.id ?? null;
}

async function sessionDetails(req: Request) {
  await connection();
  try { return await getAuth().api.getSession({ headers: req.headers, query: { disableCookieCache: true } }); }
  catch { console.error("[connect] session lookup failed"); return null; }
}

export function appRedirect(path: string, params: Record<string, string>) {
  const u = new URL(path, appUrl());
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = NextResponse.redirect(u);
  res.cookies.delete({ name: OAUTH_COOKIE, path: oauthCookieOptions.path });
  return res;
}

export function signInRedirect() {
  return NextResponse.redirect(new URL("/?signin=required", appUrl()));
}

export function readStateCookie(req: Request): string | undefined {
  const raw = req.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${OAUTH_COOKIE}=`))
    ?.slice(OAUTH_COOKIE.length + 1);
  return raw ? decodeURIComponent(raw) : undefined;
}

/** Seal state for this user and provider, set the cookie, redirect to the provider. */
export async function redirectWithState(
  req: Request,
  provider: ConnectProvider,
  target: (o: { state: string; challenge: string }) => string,
) {
  const session = await sessionDetails(req);
  if (!session) return signInRedirect();
  const userId = session.user.id;
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  const { state, challenge, cookieValue } = createOAuthState(userId, provider, next, provider === "gmail" ? session.session.id : undefined);
  if (provider === "gmail") {
    try { await getDb().insert(schema.verification).values({
      id: crypto.randomUUID(), identifier: `gmail-state:${state}`,
      value: JSON.stringify({ userId, sessionId: session.session.id }), expiresAt: new Date(Date.now() + 600_000),
    }); }
    catch { console.error("[connect] state save failed"); return appRedirect(next, { error: "provider_error", provider }); }
  }
  const res = NextResponse.redirect(target({ state, challenge }));
  res.cookies.set(OAUTH_COOKIE, cookieValue, oauthCookieOptions);
  await track(userId, "consent_screen_shown", { provider });
  return res;
}

export async function beginConnect(
  req: Request,
  provider: "gmail",
  authorizeUrl: (o: { redirectUri: string; state: string; challenge: string }) => string,
) {
  return redirectWithState(req, provider, ({ state, challenge }) =>
    authorizeUrl({ redirectUri: callbackUrl(provider), state, challenge }),
  );
}

export type ExchangedIdentity = {
  externalAccountId: string;
  display: string;
  scopes: string[];
  accessToken: string;
  refreshToken?: string | null;
  expiresInSeconds?: number | null;
  /** The provider identity this exchange proved, to register as a sign-in for the same account. */
  identity?: ProvenIdentity | null;
};

export async function finishConnect(
  req: Request,
  provider: "gmail",
  exchange: (code: string, redirectUri: string, verifier: string) => Promise<ExchangedIdentity>,
) {
  const url = new URL(req.url);
  const session = await sessionDetails(req);
  if (!session) return signInRedirect();
  const userId = session.user.id;

  const verified = verifyOAuthState(readStateCookie(req), url.searchParams.get("state"), userId, provider, session.session.id);
  const next = safeNext(verified?.next);
  const fail = (code: string) => appRedirect(next, { error: code, provider });

  const state = url.searchParams.get("state");
  if (!verified || !state) return fail("state_mismatch");
  let consumed;
  try { consumed = await getDb().delete(schema.verification).where(and(
    eq(schema.verification.identifier, `gmail-state:${state}`),
    eq(schema.verification.value, JSON.stringify({ userId, sessionId: session.session.id })),
  )).returning({ id: schema.verification.id }); }
  catch { console.error("[connect] state lookup failed"); return fail("provider_error"); }
  if (consumed.length !== 1) return fail("state_mismatch");

  const providerError = url.searchParams.get("error");
  if (providerError) {
    await track(userId, "consent_abandoned", { provider, reason: providerError.slice(0, 64) });
    return fail(providerError === "access_denied" ? "consent_declined" : "provider_error");
  }

  const code = url.searchParams.get("code");
  if (!code) return fail("state_mismatch");

  let identity: ExchangedIdentity;
  try {
    identity = await exchange(code, callbackUrl(provider), verified.verifier);
  } catch (err) {
    console.error("[connect] exchange failed", provider);
    return fail("exchange_failed");
  }

  const { identity: proven, ...conn } = identity;
  let existing: { userId: string } | undefined;
  if (proven) {
    try {
      [existing] = await getDb().select({ userId: schema.account.userId }).from(schema.account)
        .where(and(eq(schema.account.providerId, proven.provider), eq(schema.account.accountId, proven.accountId))).limit(1);
    } catch { console.error("[connect] identity lookup failed"); return fail("provider_error"); }
  }
  if (proven && !existing) {
    let sealed;
    try { sealed = await prepareGmailLogin({ userId, sessionId: session.session.id, accountId: proven.accountId,
      email: proven.email ?? "", next, mailbox: identity }); }
    catch { console.error("[connect] confirmation save failed"); return fail("provider_error"); }
    if (!sealed) return fail("login_cookie_too_large");
    const response = NextResponse.redirect(new URL("/app/confirm-login", appUrl()));
    response.cookies.set(PENDING_LOGIN_COOKIE, sealed, pendingCookieOptions);
    response.cookies.delete({ name: OAUTH_COOKIE, path: oauthCookieOptions.path });
    return response;
  }

  let connection;
  try { connection = await saveConnection({ userId, provider, ...conn, actor: `user:${userId}` }); }
  catch { console.error("[connect] mailbox save failed"); return fail("provider_error"); }
  await track(userId, "consent_granted", { provider, connection_id: connection.id });

  // One person, one account: the Google account that owns this inbox now signs in here too.
  try {
    await startSync(connection, `user:${userId}`);
  } catch (err) {
    // The connection is saved; the user can start the sync from the page.
    console.error("[connect] first sync did not start", provider, connection.id);
  }

  return appRedirect(next, existing && existing.userId !== userId
    ? { connected: provider, identity: "other_account" } : { connected: provider });
}
