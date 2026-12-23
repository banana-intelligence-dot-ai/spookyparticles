import { after } from "next/server";
import { recordUsage } from "@/lib/analytics/usage";
import { MCP_RESOURCE, oauthError, one, smallBody, validClient, validResource } from "@/lib/claude-oauth";
import { cleanClaudeExpired, exchangeClaude } from "@/lib/claude-oauth-db";
import { clientIp, createIpLimiter } from "@/lib/ip-limit";

const allow = createIpLimiter({ count: 300, perSeconds: 60 });
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;

export async function POST(req: Request) {
  if (!allow(clientIp(req))) return oauthError("rate_limited", 429);
  const body = await smallBody(req);
  if (body === null) return oauthError("invalid_request", 413);
  if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return oauthError("invalid_request");
  const form = new URLSearchParams(body);
  if ([...form.keys()].some((key) => form.getAll(key).length !== 1)) return oauthError("invalid_request");
  if (one(form, "grant_type") !== "authorization_code") return oauthError("unsupported_grant_type");
  const clientId = one(form, "client_id") ?? "";
  if (!validClient(clientId)) return oauthError("invalid_client", 401);
  const redirectUri = one(form, "redirect_uri") ?? "";
  const resource = one(form, "resource") ?? "";
  const code = one(form, "code") ?? "";
  const verifier = one(form, "code_verifier") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(code) || !verifierPattern.test(verifier) || !validResource(resource)) return oauthError("invalid_grant");
  try {
    await cleanClaudeExpired();
    const exchanged = await exchangeClaude({ code, clientId, redirectUri, resource, verifier });
    if (!exchanged) return oauthError("invalid_grant");
    // A count only: no person, no key. It runs after the answer, so a slow count can never cost someone their key.
    const props = { door: resource === MCP_RESOURCE() ? "new" : "old", access: exchanged.access };
    after(() => recordUsage({ event: "claude_connect_finished", props }));
    return Response.json({ access_token: exchanged.key, token_type: "Bearer", expires_in: 90 * 24 * 60 * 60,
      scope: exchanged.access === "write" ? "read write" : "read" }, { headers: { "cache-control": "no-store" } });
  } catch {
    console.error("Claude token database unavailable");
    return oauthError("server_error", 503);
  }
}
