/** Session-only Netlify PAT connection. Verification and later syncs use GET requests only. */
import { track } from "@/lib/analytics/server";
import { sessionUserId } from "@/lib/connect";
import { connectionProviderAvailable, publicConnection, saveConnection } from "@/lib/connections";
import { NetlifyApiError, netlify } from "@/lib/hosts/netlify";
import { ApiError, api, json } from "@/lib/http";
import { createWindowLimiter } from "@/lib/ip-limit";
import { startSync } from "@/lib/sync";

const NETLIFY_SCOPES = ["sites:read", "deploys:read"];
const allowConnectAttempt = createWindowLimiter({ limits: [{ count: 5, perSeconds: 600 }] });

export const POST = api(async (req) => {
  const userId = await sessionUserId(req);
  if (!userId) throw new ApiError(401, "unauthorized", "Sign in first");
  if (!allowConnectAttempt(userId)) throw new ApiError(429, "rate_limited", "Too many Netlify connection attempts. Try again in 10 minutes.");
  let body: { token?: unknown };
  try {
    body = await req.json() as { token?: unknown };
  } catch {
    throw new ApiError(400, "bad_request", "Send JSON with a token field");
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (token.length < 20 || token.length > 200) throw new ApiError(400, "token_required", "Paste a Netlify personal access token");
  if (!await connectionProviderAvailable("netlify")) throw new ApiError(404, "not_found", "Not found");

  let verified;
  try {
    verified = await netlify.verify(token);
  } catch (error) {
    if (error instanceof NetlifyApiError && error.status === 429) throw new ApiError(503, "netlify_busy", "Netlify is rate limiting. Try again in a minute.");
    if (error instanceof NetlifyApiError) throw new ApiError(502, "netlify_unavailable", "Netlify did not answer. Try again in a minute.");
    throw error;
  }
  if (!verified.ok) throw new ApiError(400, "token_rejected", "Netlify did not accept that token. Check it was copied whole and is active.");

  const connection = await saveConnection({
    userId,
    provider: "netlify",
    externalAccountId: verified.accountIds[0],
    display: verified.label,
    scopes: NETLIFY_SCOPES,
    accessToken: token,
    actor: `user:${userId}`,
  });
  await track(userId, "consent_granted", { provider: "netlify", connection_id: connection.id });
  const sync = await startSync(connection, `user:${userId}`).catch(() => null);
  return json({ connection: publicConnection(connection), sync });
});
