import { after, NextResponse } from "next/server";
import { randomToken } from "@/lib/crypto";
import { appUrl } from "@/lib/env";
import { recordUsage } from "@/lib/analytics/usage";
import { CALLBACK, COOKIE, COOKIE_OPTIONS, callback, one, sealWaiting, validClient, validResource, MCP_RESOURCE, type Waiting } from "@/lib/claude-oauth";

const plain = () => new Response("<!doctype html><html lang=\"en\"><title>Spooky connection</title><h1>Spooky connection</h1><p>This Claude connection cannot continue. Start again in Claude.</p></html>",
  { status: 400, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
const challengePattern = /^[A-Za-z0-9._~-]{43,128}$/;

export function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const client = one(params, "client_id");
  const redirect = one(params, "redirect_uri");
  if (!client || !validClient(client) || redirect !== CALLBACK) return plain();
  const state = one(params, "state");
  const waiting: Waiting = { id: randomToken(24), clientId: client, redirectUri: redirect,
    challenge: one(params, "code_challenge") ?? "", resource: one(params, "resource") ?? "", state: state ?? "", expiresAt: Date.now() + 600_000 };
  const invalid = !state || state.length > 1024 || !challengePattern.test(waiting.challenge) ||
    one(params, "code_challenge_method") !== "S256" || one(params, "response_type") !== "code" || !validResource(waiting.resource) ||
    [...params.keys()].some((key) => params.getAll(key).length !== 1);
  if (invalid) return NextResponse.redirect(callback(waiting, { error: "invalid_request" }));
  // A count only: no person, no client id, no address. It runs after the answer, so it can never hold up sign-in.
  const door = waiting.resource === MCP_RESOURCE() ? "new" : "old";
  after(() => recordUsage({ event: "claude_connect_started", props: { door } }));
  const res = NextResponse.redirect(new URL("/app/connect-app", appUrl()));
  res.cookies.set(COOKIE, sealWaiting(waiting), COOKIE_OPTIONS);
  res.headers.set("cache-control", "no-store");
  return res;
}
