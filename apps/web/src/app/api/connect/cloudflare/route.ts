/**
 * POST /api/connect/cloudflare: the person pastes a read-only Cloudflare API token.
 *
 * Session only, like the Vercel paste: the human makes the token and pastes it, so no
 * agent ever holds it. The token is checked with GET requests only, refused when Cloudflare
 * shows it carries an edit permission, sealed with the master key, and the first inventory
 * starts. The token value appears in no log, no audit row, no URL and no response.
 */
import { track } from "@/lib/analytics/server";
import { sessionUserId } from "@/lib/connect";
import { saveConnection } from "@/lib/connections";
import { CloudflareApiError, cloudflare } from "@/lib/hosts/cloudflare";
import { ApiError, api, json } from "@/lib/http";
import { startSync } from "@/lib/sync";

/** What the token is for. Read-only by construction: the client only sends GET. */
const CLOUDFLARE_SCOPES = ["workers:read", "pages:read", "account-settings:read", "zone:read"];

/** Recorded when the token cannot read its own policies: we never saw its scopes, so we do not claim any. */
const UNVERIFIED_SCOPES = ["unverified (token cannot read its own policies)"];

/** Cloudflare API tokens are opaque strings of letters, digits, _ and -. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,200}$/;

export const POST = api(async (req) => {
  const userId = await sessionUserId(req);
  if (!userId) throw new ApiError(401, "unauthorized", "Sign in first");
  let body: { token?: unknown };
  try {
    body = (await req.json()) as { token?: unknown };
  } catch {
    throw new ApiError(400, "bad_request", "Send JSON with a token field");
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!TOKEN_SHAPE.test(token)) throw new ApiError(400, "token_shape", "That does not look like a Cloudflare API token. Paste the value shown once when you created it.");

  let verified;
  try {
    verified = await cloudflare.verify(token);
  } catch (err) {
    if (err instanceof CloudflareApiError && err.status === 429) throw new ApiError(503, "cloudflare_busy", "Cloudflare is rate limiting. Try again in a minute.");
    if (err instanceof CloudflareApiError) throw new ApiError(502, "cloudflare_unavailable", "Cloudflare did not answer. Try again in a minute.");
    throw err;
  }
  if (!verified.ok) {
    if (verified.reason === "edit_permission") throw new ApiError(400, "token_can_edit", "That token can change things on Cloudflare. Spooky only reads: make one with Read permissions only.");
    if (verified.reason === "no_account") throw new ApiError(400, "token_scope", "Cloudflare accepted the token but it reads no account. Add Account Settings Read for your account.");
    throw new ApiError(400, "token_rejected", "Cloudflare did not accept that token. Check it was copied whole and is active.");
  }

  const c = await saveConnection({
    userId,
    provider: "cloudflare",
    externalAccountId: [...verified.accountIds].sort().join(","),
    display: verified.label,
    scopes: verified.scopesUnverified ? UNVERIFIED_SCOPES : CLOUDFLARE_SCOPES,
    accessToken: token,
    actor: `user:${userId}`,
  });
  await track(userId, "consent_granted", { provider: "cloudflare", connection_id: c.id });
  const sync = await startSync(c, `user:${userId}`).catch(() => null);
  return json({
    connection: { id: c.id, provider: c.provider, display: c.display, status: c.status },
    accounts: verified.accountIds.length,
    sync,
  });
});
