import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { clientId } from "@/lib/claude-oauth";
import { POST } from "./route";
import { cleanClaudeExpired, exchangeClaude } from "@/lib/claude-oauth-db";

vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: (task: () => unknown) => { void task(); } }));
const counted = vi.hoisted(() => vi.fn(async (_: object) => undefined));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: counted }));
vi.mock("@/lib/claude-oauth-db", () => ({ cleanClaudeExpired: vi.fn(async () => undefined), exchangeClaude: vi.fn(async () => null) }));
const origin = "https://spookyparticles.com";
const callback = "https://claude.ai/api/mcp/auth_callback";
const prior = { master: process.env.SP_MASTER_KEY, url: process.env.BETTER_AUTH_URL };
beforeAll(() => { process.env.SP_MASTER_KEY = Buffer.alloc(32, 27).toString("base64"); process.env.BETTER_AUTH_URL = origin; });
afterAll(() => {
  if (prior.master === undefined) delete process.env.SP_MASTER_KEY; else process.env.SP_MASTER_KEY = prior.master;
  if (prior.url === undefined) delete process.env.BETTER_AUTH_URL; else process.env.BETTER_AUTH_URL = prior.url;
});
let ip = 0;
function request(change: Record<string, string> = {}) {
  const form = { grant_type: "authorization_code", client_id: clientId(), redirect_uri: callback,
    resource: `${origin}/api/mcp`, code: "a".repeat(43), code_verifier: "v".repeat(43), ...change };
  return new Request(`${origin}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded",
    "x-forwarded-for": `198.51.100.${++ip}` }, body: new URLSearchParams(form) });
}

it.each(["http://claude.ai/api/mcp/auth_callback", "https://elsewhere.test/api/mcp/auth_callback", `${callback}/`,
  `${callback}/extra`, `${callback}?x=1`, "https://person@claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"])("counts an existing code with return address %s", async (address) => {
  vi.mocked(exchangeClaude).mockClear();
  expect((await POST(request({ redirect_uri: address }))).status).toBe(400);
  expect(exchangeClaude).toHaveBeenCalledOnce();
  expect(vi.mocked(exchangeClaude).mock.calls[0][0].redirectUri).toBe(address);
});

it("gives a fixed error and log when the database is unavailable", async () => {
  vi.mocked(cleanClaudeExpired).mockRejectedValueOnce(new Error("request value must not be logged"));
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const answer = await POST(request());
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ error: "server_error" });
    expect(logged.mock.calls).toEqual([["Claude token database unavailable"]]);
  } finally { logged.mockRestore(); }
});

it.each(["", "short", "a".repeat(129)])("refuses a missing or invalid verifier: %s", async (code_verifier) => {
  vi.mocked(exchangeClaude).mockClear();
  expect((await POST(request({ code_verifier }))).status).toBe(400);
  expect(exchangeClaude).not.toHaveBeenCalled();
});

it("refuses duplicate form parameters and other grants", async () => {
  const duplicated = request();
  const text = await duplicated.text();
  const repeated = new Request(`${origin}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded",
    "x-forwarded-for": `198.51.100.${++ip}` }, body: `${text}&code=another` });
  expect(await (await POST(repeated)).json()).toEqual({ error: "invalid_request" });
  expect(await (await POST(request({ grant_type: "refresh_token" }))).json()).toEqual({ error: "unsupported_grant_type" });
});

it("returns a 401 for a client that was not registered", async () => {
  const answer = await POST(request({ client_id: "invalid" }));
  expect(answer.status).toBe(401);
  expect(await answer.json()).toEqual({ error: "invalid_client" });
});

it("returns a token without caching it", async () => {
  vi.mocked(exchangeClaude).mockResolvedValueOnce({ key: "test-key", access: "read" });
  const answer = await POST(request());
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.json()).toEqual({ access_token: "test-key", token_type: "Bearer", expires_in: 90 * 24 * 60 * 60, scope: "read" });
});

it("limits token requests per IP at 300 per minute", async () => {
  // Keep the token bucket's clock still while the overloaded Mac processes the burst.
  vi.useFakeTimers({ toFake: ["Date"] });
  const oneIp = "203.0.113.210";
  const make = () => { const req = request(); req.headers.set("x-forwarded-for", oneIp); return req; };
  try {
    for (let i = 0; i < 300; i++) expect((await POST(make())).status).toBe(400);
    expect((await POST(make())).status).toBe(429);
  } finally { vi.useRealTimers(); }
});

it("counts a finished connection without the key or the person", async () => {
  counted.mockClear();
  expect((await POST(request())).status).toBe(400);
  expect(counted).not.toHaveBeenCalled();
  vi.mocked(exchangeClaude).mockResolvedValueOnce({ key: "sp_secret", access: "read" } as never);
  expect((await POST(request({ resource: `${origin}/mcp` }))).status).toBe(200);
  expect(counted.mock.calls).toEqual([[{ event: "claude_connect_finished", props: { door: "new", access: "read" } }]]);
});

it("answers with the key even when counting never finishes", async () => {
  counted.mockImplementationOnce(() => new Promise<undefined>(() => undefined));
  vi.mocked(exchangeClaude).mockResolvedValueOnce({ key: "sp_secret", access: "read" } as never);
  const answer = await POST(request({ resource: `${origin}/mcp` }));
  expect(answer.status).toBe(200);
  expect((await answer.json()).access_token).toBe("sp_secret");
});
