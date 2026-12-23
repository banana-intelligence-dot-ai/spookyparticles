import { CALLBACK, clientId, oauthError, smallBody } from "@/lib/claude-oauth";
import { clientIp, createIpLimiter } from "@/lib/ip-limit";

const allow = createIpLimiter({ count: 120, perSeconds: 60 });

export async function POST(req: Request) {
  if (!allow(clientIp(req))) return oauthError("rate_limited", 429);
  const text = await smallBody(req);
  if (text === null) return oauthError("invalid_request", 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return oauthError("invalid_request"); }
  if (body === null || typeof body !== "object" || Array.isArray(body)) return oauthError("invalid_request");
  if (!Array.isArray(body.redirect_uris) || body.redirect_uris.length !== 1 || body.redirect_uris[0] !== CALLBACK) return oauthError("invalid_redirect_uri");
  return Response.json({ client_id: clientId(), redirect_uris: [CALLBACK], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"] },
    { status: 201, headers: { "cache-control": "no-store" } });
}
