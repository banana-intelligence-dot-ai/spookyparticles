import { timingSafeEqual } from "node:crypto";
import { appUrl } from "./env";
import { oauthClientSignature, openOAuthRequest, randomToken, sealOAuthRequest, validOAuthClientSignature } from "./crypto";

export const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const COOKIE = "sp_claude_connect";
export const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/app/connect-app", maxAge: 600 };
export const RESOURCE = () => `${appUrl()}/api/mcp`;
export const METADATA = () => `${appUrl()}/.well-known/oauth-protected-resource/api/mcp`;
export const MCP_RESOURCE = () => `${appUrl()}/mcp`;
export const MCP_METADATA = () => `${appUrl()}/.well-known/oauth-protected-resource/mcp`;
export const validResource = (resource: string) => resource === RESOURCE() || resource === MCP_RESOURCE();
export type Waiting = { id: string; clientId: string; redirectUri: string; challenge: string; resource: string; state: string; expiresAt: number };

export function equal(a: string, b: string): boolean {
  const left = Buffer.from(a); const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function clientId(): string {
  const value = `claude-v1.${randomToken(18)}`;
  return `${value}.${oauthClientSignature(value)}`;
}
export function validClient(id: string): boolean {
  const match = /^(claude-v1\.[A-Za-z0-9_-]{24})\.([A-Za-z0-9_-]{43})$/.exec(id);
  return Boolean(match && validOAuthClientSignature(match[1], match[2]));
}
export function sealWaiting(value: Waiting): string { return sealOAuthRequest(JSON.stringify(value)); }
export function readWaiting(value: string | undefined): Waiting | null {
  if (!value) return null;
  try {
    const data = JSON.parse(openOAuthRequest(value)) as Waiting;
    return data && typeof data.id === "string" && typeof data.clientId === "string" && typeof data.state === "string" &&
      validResource(data.resource) && data.redirectUri === CALLBACK && data.expiresAt > Date.now() ? data : null;
  } catch { return null; }
}
export function cookieFrom(req: Request): string | undefined {
  const raw = req.headers.get("cookie")?.split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  try { return raw ? decodeURIComponent(raw) : undefined; } catch { return undefined; }
}
export function oauthError(error: string, status = 400): Response {
  return Response.json({ error }, { status, headers: { "cache-control": "no-store" } });
}
export function callback(waiting: Waiting, fields: Record<string, string>): URL {
  const url = new URL(waiting.redirectUri);
  for (const [key, value] of Object.entries({ ...fields, state: waiting.state, iss: appUrl() })) url.searchParams.set(key, value);
  return url;
}
export function one(params: URLSearchParams, key: string): string | null {
  const all = params.getAll(key);
  return all.length === 1 ? all[0] : null;
}
export async function smallBody(req: Request, max = 4096): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > max) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString("utf8");
}
