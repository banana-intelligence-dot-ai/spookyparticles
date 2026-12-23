import { afterAll, beforeAll, expect, it, vi } from "vitest";
const counted = vi.hoisted(() => vi.fn(async (_: { event: string; userId?: string | null; props?: Record<string, unknown> }) => undefined));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: counted }));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), connection: async () => undefined, after: (task: () => unknown) => { void task(); } }));
import { createHash } from "node:crypto";
import { GET as protectedGet } from "../../.well-known/oauth-protected-resource/route";
import { GET as protectedMcpGet } from "../../.well-known/oauth-protected-resource/mcp/route";
import { GET as serverGet } from "../../.well-known/oauth-authorization-server/route";
import { POST as register } from "./register/route";
import { GET as authorize } from "./authorize/route";
import { readWaiting, sealWaiting, smallBody, validClient } from "@/lib/claude-oauth";
import { keyIdFor, openOAuthRequest, openPendingLogin, sealOAuthRequest } from "@/lib/crypto";

const origin = "https://spookyparticles.com";
const callback = "https://claude.ai/api/mcp/auth_callback";
const prior = { master: process.env.SP_MASTER_KEY, url: process.env.BETTER_AUTH_URL };
beforeAll(() => { process.env.SP_MASTER_KEY = Buffer.alloc(32, 19).toString("base64"); process.env.BETTER_AUTH_URL = origin; });
afterAll(() => {
  if (prior.master === undefined) delete process.env.SP_MASTER_KEY; else process.env.SP_MASTER_KEY = prior.master;
  if (prior.url === undefined) delete process.env.BETTER_AUTH_URL; else process.env.BETTER_AUTH_URL = prior.url;
});

let ip = 0;
const registerWith = (redirect_uris: string[], extra: Record<string, unknown> = {}) => register(new Request(`${origin}/api/oauth/register`, {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}` }, body: JSON.stringify({ redirect_uris, ...extra }),
}));

it("describes one canonical resource and a code-only public client", async () => {
  expect(await (await protectedGet()).json()).toEqual({ resource: `${origin}/api/mcp`, resource_name: "Spooky", authorization_servers: [origin], scopes_supported: ["read", "write"], bearer_methods_supported: ["header"] });
  const server = await (await serverGet()).json();
  expect(server).toMatchObject({ issuer: origin, response_types_supported: ["code"], grant_types_supported: ["authorization_code"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
  expect(JSON.stringify(server)).not.toMatch(/refresh|offline_access/);
  const registered = await registerWith([callback], { client_name: "Claude", unknown: true });
  expect(registered.status).toBe(201);
  const client = await registered.json();
  expect(client).toMatchObject({ redirect_uris: [callback], token_endpoint_auth_method: "none" });
  expect((await (await registerWith([callback])).json()).client_id).not.toBe(client.client_id);
});

it("describes the strict MCP resource with the same sign-in server", async () => {
  expect(await (await protectedMcpGet()).json()).toEqual({ resource: `${origin}/mcp`, resource_name: "Spooky", authorization_servers: [origin], scopes_supported: ["read", "write"], bearer_methods_supported: ["header"] });
});

it("accepts only the two exact resources in authorization and waiting requests", async () => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: "a".repeat(43), code_challenge_method: "S256", resource: `${origin}/mcp` });
  for (const resource of [`${origin}/mcp`, `${origin}/api/mcp`]) {
    params.set("resource", resource);
    expect(authorize(new Request(`${origin}/api/oauth/authorize?${params}`)).status).toBe(307);
    expect(readWaiting(sealWaiting({ id: "r", clientId: client, redirectUri: callback, challenge: "a".repeat(43), state: "s", resource, expiresAt: Date.now() + 60_000 }))?.resource).toBe(resource);
  }
  for (const resource of [`${origin}/mcp/`, `${origin}/mcp?x=1`, `${origin}/api/mcp/`, "https://elsewhere.test/mcp"]) {
    params.set("resource", resource);
    expect(new URL(authorize(new Request(`${origin}/api/oauth/authorize?${params}`)).headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  }
});

it("reads the live site address for both descriptions", async () => {
  process.env.BETTER_AUTH_URL = "https://preview.example.test";
  try {
    expect((await (await protectedGet()).json()).resource).toBe("https://preview.example.test/api/mcp");
    expect((await (await serverGet()).json()).issuer).toBe("https://preview.example.test");
  } finally { process.env.BETTER_AUTH_URL = origin; }
});

it.each(["http://claude.ai/api/mcp/auth_callback", "https://elsewhere.test/api/mcp/auth_callback", `${callback}/`,
  `${callback}/extra`, `${callback}?x=1`, "https://person@claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"])("keeps the callback exact: %s", async (address) => {
  expect((await registerWith([address])).status).toBe(400);
  const valid = await registerWith([callback]);
  const client = (await valid.json()).client_id as string;
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${new URLSearchParams({ client_id: client, redirect_uri: address, state: "s" })}`));
  expect(result.status).toBe(400);
  expect(result.headers.get("location")).toBeNull();
});

it("accepts S256 and carries the request to the consent page", async () => {
  const registered = await registerWith([callback]);
  const client = (await registered.json()).client_id as string;
  const challenge = createHash("sha256").update("a".repeat(43)).digest("base64url");
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: challenge, code_challenge_method: "S256", resource: `${origin}/api/mcp` });
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(result.status).toBe(307);
  expect(result.headers.get("location")).toBe(`${origin}/app/connect-app`);
  expect(result.headers.get("set-cookie")).toContain("HttpOnly");
  expect(result.headers.get("set-cookie")).toContain("SameSite=lax");
  expect(result.headers.get("set-cookie")).toContain("Secure");
  expect(result.headers.get("set-cookie")).toContain("Path=/app/connect-app");
  expect(result.headers.get("set-cookie")).toContain("Max-Age=600");
  params.set("code_challenge_method", "plain");
  const invalid = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(new URL(invalid.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  params.set("code_challenge_method", "S256"); params.append("state", "another");
  expect(new URL(authorize(new Request(`${origin}/api/oauth/authorize?${params}`)).headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
});

it("keeps unrecognized clients on the Spooky page", () => {
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${new URLSearchParams({ client_id: "other", redirect_uri: callback })}`));
  expect(result.status).toBe(400);
  expect(result.headers.get("location")).toBeNull();
  expect(result.headers.get("content-type")).toContain("text/html");
});

it("limits registration bodies without relying on Content-Length", async () => {
  expect(await smallBody(new Request(`${origin}/api/oauth/register`, { method: "POST", body: "x".repeat(4097) }))).toBeNull();
});

it.each(["null", "[]", '"text"', "17"])("refuses a non-object registration body: %s", async (body) => {
  const answer = await register(new Request(`${origin}/api/oauth/register`, { method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}` }, body }));
  expect(answer.status).toBe(400);
  expect(await answer.json()).toEqual({ error: "invalid_request" });
});

it("limits registration requests per IP at 120 per minute", async () => {
  const oneIp = "203.0.113.211";
  const make = () => new Request(`${origin}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": oneIp },
    body: JSON.stringify({ redirect_uris: [callback] }) });
  for (let i = 0; i < 120; i++) expect((await register(make())).status).toBe(201);
  expect((await register(make())).status).toBe(429);
});

it("seals consent requests in a separate key space", () => {
  const sealed = sealOAuthRequest("request");
  expect(openOAuthRequest(sealed)).toBe("request");
  expect(() => openPendingLogin(sealed)).toThrow();
});

it("keeps registered clients valid across a key change", async () => {
  const old = Buffer.alloc(32, 21).toString("base64");
  const fresh = Buffer.alloc(32, 22).toString("base64");
  const priorPrevious = process.env.SP_MASTER_KEY_PREVIOUS;
  process.env.SP_MASTER_KEY = old;
  const id = (await (await registerWith([callback])).json()).client_id as string;
  process.env.SP_MASTER_KEY = fresh;
  process.env.SP_MASTER_KEY_PREVIOUS = old;
  try { expect(validClient(id)).toBe(true); }
  finally {
    process.env.SP_MASTER_KEY = Buffer.alloc(32, 19).toString("base64");
    if (priorPrevious === undefined) delete process.env.SP_MASTER_KEY_PREVIOUS; else process.env.SP_MASTER_KEY_PREVIOUS = priorPrevious;
  }
  expect(keyIdFor(Buffer.alloc(32, 21))).not.toBe(keyIdFor(Buffer.alloc(32, 22)));
});

it.each(["response_type", "code_challenge", "code_challenge_method", "resource", "state"])("requires %s", async (missing) => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: "a".repeat(43), code_challenge_method: "S256", resource: `${origin}/api/mcp` });
  params.delete(missing);
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  const target = new URL(result.headers.get("location")!);
  expect(target.origin + target.pathname).toBe(callback);
  expect(target.searchParams.get("error")).toBe("invalid_request");
  expect(target.searchParams.get("iss")).toBe(origin);
  expect(target.searchParams.get("state")).toBe(missing === "state" ? "" : "chosen");
});

it.each(["plain", "S384"])("refuses %s code challenges", async (method) => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: "a".repeat(43), code_challenge_method: method, resource: `${origin}/api/mcp` });
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(new URL(result.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
});

it.each(["response_type", "state", "code_challenge", "code_challenge_method", "resource"])("refuses a repeated %s", async (repeated) => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: "a".repeat(43), code_challenge_method: "S256", resource: `${origin}/api/mcp` });
  params.append(repeated, params.get(repeated)!);
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(new URL(result.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
});

it.each([{ state: "x".repeat(1025) }, { response_type: "token" }, { code_challenge: "a".repeat(42) }])("refuses invalid authorization fields: %j", async (change) => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "chosen",
    code_challenge: "a".repeat(43), code_challenge_method: "S256", resource: `${origin}/api/mcp`, ...change });
  const result = authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(new URL(result.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
});

it("counts a real start and nothing about the person", async () => {
  const client = (await (await registerWith([callback])).json()).client_id as string;
  const params = new URLSearchParams({ client_id: client, redirect_uri: callback, response_type: "code", state: "private-state",
    code_challenge: "a".repeat(43), code_challenge_method: "S256", resource: `${origin}/mcp` });
  counted.mockClear();
  authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(counted.mock.calls).toEqual([[{ event: "claude_connect_started", props: { door: "new" } }]]);
  counted.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
  expect(authorize(new Request(`${origin}/api/oauth/authorize?${params}`)).status).toBe(307);
  counted.mockClear();
  params.set("response_type", "token");
  authorize(new Request(`${origin}/api/oauth/authorize?${params}`));
  expect(counted).not.toHaveBeenCalled();
});
