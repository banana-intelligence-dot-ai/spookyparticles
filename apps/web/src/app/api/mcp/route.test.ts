import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  handle: vi.fn(),
  recordAgentUse: vi.fn(),
  useRealAgentUse: false,
  scheduled: [] as Array<() => unknown>,
  after: vi.fn((callback: () => unknown) => { mocks.scheduled.push(callback); }),
  findApiKeyOwnerByHash: vi.fn(async () => ({ userId: "outside-user" } as { userId: string } | null)),
  recordUsage: vi.fn(async (..._args: unknown[]) => undefined),
  track: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("next/server", () => ({ connection: async () => undefined, after: mocks.after }));
vi.mock("@vercel/analytics/server", () => ({ track: mocks.track }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: mocks.recordUsage }));
vi.mock("@/lib/api-keys", () => ({ findApiKeyOwnerByHash: mocks.findApiKeyOwnerByHash }));
vi.mock("@/lib/agent-use", async (original) => {
  const real = await original<typeof import("@/lib/agent-use")>();
  return {
    ...real,
    recordAgentUse: (...args: Parameters<typeof real.recordAgentUse>) =>
      mocks.useRealAgentUse ? real.recordAgentUse(...args) : mocks.recordAgentUse(...args),
  };
});
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));

vi.mock("@/lib/mcp/protocol", async (original) => {
  const real = await original<typeof import("@/lib/mcp/protocol")>();
  return { ...real, handleJsonRpc: (...args: Parameters<typeof real.handleJsonRpc>) => { if (Array.isArray(safeParse(args[0]))) mocks.handle(); return real.handleJsonRpc(...args); } };
});
const safeParse = (raw: string) => { try { return JSON.parse(raw); } catch { return null; } };

import { POST } from "./route";
import * as mcpTools from "@/lib/mcp/tools";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import type { ToolRegistry } from "@/lib/mcp/protocol";

const full = { userId: "u", via: "api_key" as const, scopes: ["read", "write", "approve"] as ("read" | "write" | "approve")[], label: "api_key:k" };
let ip = 0;
const post = (body: unknown, headers: Record<string, string> = {}, from = `198.51.100.${++ip}`) =>
  POST(new Request("https://spookyparticles.com/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": from, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), undefined);
const rpc = (method: string, params?: unknown, id = 1) => ({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const init = rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "glama", version: "1" } });
const key = { authorization: "Bearer sp_live_x" };
const originalVercelEnv = process.env.VERCEL_ENV;
const originalOurUserIds = process.env.SPOOKY_OUR_USER_IDS;
const originalDevUserIds = process.env.SPOOKY_DEV_USER_IDS;
const runScheduled = async () => {
  await Promise.all(mocks.scheduled.splice(0).map((callback) => callback()));
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useRealAgentUse = false;
  mocks.scheduled.length = 0;
  mocks.requireActor.mockResolvedValue(full);
  mocks.findApiKeyOwnerByHash.mockResolvedValue({ userId: "outside-user" });
  process.env.VERCEL_ENV = "production";
  process.env.SPOOKY_OUR_USER_IDS = "";
  process.env.SPOOKY_DEV_USER_IDS = "";
});

afterAll(() => {
  if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnv;
  if (originalOurUserIds === undefined) delete process.env.SPOOKY_OUR_USER_IDS;
  else process.env.SPOOKY_OUR_USER_IDS = originalOurUserIds;
  if (originalDevUserIds === undefined) delete process.env.SPOOKY_DEV_USER_IDS;
  else process.env.SPOOKY_DEV_USER_IDS = originalDevUserIds;
});

it("keyless initialize, tools/list and ping answer 200 with JSON-RPC results", async () => {
  for (const body of [init, rpc("tools/list"), rpc("ping")]) {
    const res = await post(body);
    expect(res.status).toBe(200);
    const out = await res.json();
    expect(out.jsonrpc).toBe("2.0");
    expect(out.result).toBeDefined();
  }
  expect(mocks.requireActor).not.toHaveBeenCalled();
});

it("keyless notifications/initialized is accepted with 202", async () => {
  expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
});

it("keyless tools/call still returns 401", async () => {
  const res = await post(rpc("tools/call", { name: "list_findings", arguments: {} }));
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe('Bearer resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/api/mcp"');
  expect((await res.json()).error).toBe("A Bearer agent key is required");
});

it("an unknown or unimplemented keyless method returns 401", async () => {
  for (const method of ["resources/list", "prompts/list", "completion/complete", "nope"]) {
    expect((await post(rpc(method))).status).toBe(401);
  }
});

it("any keyless batch (even all allowlisted), bad JSON or a non-object returns 401, and never reaches the handler", async () => {
  expect((await post([rpc("ping"), rpc("tools/call", { name: "list_findings" }, 2)])).status).toBe(401);
  expect((await post("{not json")).status).toBe(401);
  expect((await post("42")).status).toBe(401);
  expect((await post([rpc("ping"), rpc("ping", undefined, 2)])).status).toBe(401);
  expect((await post([rpc("tools/list")])).status).toBe(401);
  expect(mocks.handle).not.toHaveBeenCalled();
});

it("frozen discovery: HTTP tools/list equals buildMcpToolSurface(mcpTools.toolsFor(actor)).listed at all keyed scopes, keyless equals full control, and hidden aliases remain callable", async () => {
  const scopes = [
    ["read"],
    ["read", "approve"],
    ["read", "write"],
    ["read", "write", "approve"],
  ] as const;
  let keyedFull: unknown[] = [];

  for (const actorScopes of scopes) {
    const actor = { ...full, scopes: [...actorScopes] };
    mocks.requireActor.mockResolvedValueOnce(actor);
    const actual = (await (await post(rpc("tools/list"), key)).json()).result.tools;
    const expected = buildMcpToolSurface(mcpTools.toolsFor(actor)).listed;
    expect(actual.map((tool: { name: string }) => tool.name)).toEqual(Object.keys(expected));
    expect(actual).toHaveLength(6);
    expect(actual.some((tool: { name: string }) => Object.hasOwn(mcpTools.toolsFor(full), tool.name))).toBe(false);
    if (actorScopes.length === 3) keyedFull = actual;
  }

  const keyless = (await (await post(rpc("tools/list"))).json()).result.tools;
  expect(keyless).toEqual(keyedFull);

  mocks.requireActor.mockResolvedValue(full);
  const before = mocks.recordAgentUse.mock.calls.length;
  const core = await (await post(rpc("tools/call", { name: "projects", arguments: { action: "status" } }), key)).json();
  const alias = await (await post(rpc("tools/call", { name: "project_status", arguments: {} }), key)).json();
  expect(core.error).toEqual(alias.error);
  expect(core.error).toMatchObject({ code: -32602 });
  expect(mocks.recordAgentUse.mock.calls.length).toBe(before + 2);
  expect(mocks.recordAgentUse.mock.calls.slice(before).map((call) => call[2])).toEqual([
    { tool: "projects", action: "status" },
    { tool: "project_status" },
  ]);
});

it("keyless discovery deep-equals the named keyed full-control listed surface and keyless calls stay 401, each recording one MCP door hit with no tool or action props", async () => {
  const before = mocks.recordAgentUse.mock.calls.length;
  const listed = buildMcpToolSurface(mcpTools.toolsFor(full)).listed as ToolRegistry;
  const expected = Object.entries(listed).map(([name, tool]) => ({
    name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: tool.annotations,
  }));
  const keyless = (await (await post(rpc("tools/list"))).json()).result.tools;
  const call = await post(rpc("tools/call", { name: "projects", arguments: { action: "list" } }));

  expect(keyless).toEqual(expected);
  expect(call.status).toBe(401);
  const added = mocks.recordAgentUse.mock.calls.slice(before);
  expect(added).toHaveLength(2);
  for (const args of added) {
    expect(args[1]).toBe("mcp");
    expect(args).toHaveLength(2);
  }
});

it("every MCP POST records agent_use exactly once, with tool props only on a resolved tools/call", async () => {
  const request = (body: string, headers: Record<string, string> = {}, url = "https://spookyparticles.com/api/mcp") =>
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}`, "user-agent": "ClaudeBot/1.0", ...headers },
      body,
    });
  const cases = [
    { name: "keyless tools/call", body: JSON.stringify(rpc("tools/call", { name: "projects", arguments: { action: "list" } })), status: 401 },
    { name: "invalid-key tools/call", body: JSON.stringify(rpc("tools/call", { name: "projects", arguments: { action: "list" } })), headers: key, status: 401, invalidKey: true },
    { name: "empty keyless body", body: "", status: 401 },
    { name: "empty keyed body", body: "", headers: key, status: 200 },
    { name: "malformed keyless JSON", body: "{not json", status: 401 },
    { name: "malformed keyed JSON", body: "{not json", headers: key, status: 200 },
    { name: "keyed tools/list", body: JSON.stringify(rpc("tools/list")), headers: key, status: 200 },
    { name: "keyed ping", body: JSON.stringify(rpc("ping")), headers: key, status: 200 },
    { name: "keyless notification", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), status: 202 },
    { name: "keyed notification", body: JSON.stringify({ jsonrpc: "2.0", method: "ping" }), headers: key, status: 202 },
    {
      name: "keyed batch with multiple resolved tools/call messages",
      body: JSON.stringify([
        rpc("tools/call", { name: "projects", arguments: { action: "status" } }),
        rpc("tools/call", { name: "project_status", arguments: {} }, 2),
      ]),
      headers: key,
      status: 200,
    },
    {
      name: "keyed core tools/call",
      body: JSON.stringify(rpc("tools/call", { name: "projects", arguments: { action: "list" } })),
      headers: key,
      status: 200,
      metadata: { tool: "projects", action: "list" },
    },
    {
      name: "keyed hidden-alias tools/call",
      body: JSON.stringify(rpc("tools/call", { name: "project_status", arguments: {} })),
      headers: key,
      status: 200,
      metadata: { tool: "project_status" },
    },
  ];

  for (const testCase of cases) {
    mocks.recordAgentUse.mockClear();
    if (testCase.invalidKey) mocks.requireActor.mockRejectedValueOnce(new ApiError(401, "unauthorized", "bad"));
    const req = request(testCase.body, testCase.headers);
    const response = await POST(req, undefined);

    expect.soft(response.status, testCase.name).toBe(testCase.status);
    expect.soft(mocks.recordAgentUse.mock.calls, testCase.name).toEqual([
      testCase.metadata === undefined ? [req, "mcp"] : [req, "mcp", testCase.metadata],
    ]);
  }

  mocks.useRealAgentUse = true;
  const ownTrafficMethods = [rpc("ping"), rpc("tools/list")];
  for (const method of ownTrafficMethods) {
    mocks.track.mockClear();
    mocks.recordUsage.mockClear();
    mocks.scheduled.length = 0;
    const req = request(JSON.stringify(method), key);
    expect((await POST(req, undefined)).status).toBe(200);
    await runScheduled();
    expect(mocks.track).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
  }

  const exclusions: Array<{ name: string; headers: Record<string, string>; url?: string; vercelEnv?: string }> = [
    { name: "monitor header", headers: { ...key, "x-spooky-monitor": "1" } },
    { name: "notrack query", headers: key, url: "https://spookyparticles.com/api/mcp?notrack=1" },
    { name: "monitor user agent", headers: { ...key, "user-agent": "SpookyParticles-Monitor/1.0" } },
    { name: "uptime user agent", headers: { ...key, "user-agent": "Acme-Uptime/1.0" } },
    { name: "healthcheck user agent", headers: { ...key, "user-agent": "Healthcheck-Agent/1.0" } },
    { name: "same-origin browser", headers: { "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0" } },
    { name: "non-production", headers: key, vercelEnv: "preview" },
  ];
  for (const method of ownTrafficMethods) {
    for (const exclusion of exclusions) {
      mocks.track.mockClear();
      mocks.recordUsage.mockClear();
      mocks.scheduled.length = 0;
      process.env.VERCEL_ENV = exclusion.vercelEnv ?? "production";
      const req = request(JSON.stringify(method), exclusion.headers, exclusion.url);
      expect((await POST(req, undefined)).status, exclusion.name).toBe(200);
      await runScheduled();
      expect(mocks.track, exclusion.name).not.toHaveBeenCalled();
      expect(mocks.recordUsage, exclusion.name).not.toHaveBeenCalled();
    }
  }
  process.env.VERCEL_ENV = "production";
});

it("keyed behavior is unchanged: key works, bad key is 401, tools/call runs", async () => {
  expect((await post(init, key)).status).toBe(200);
  const call = await (await post(rpc("tools/call", { name: "nope" }), key)).json();
  expect(call.error.message).toBe("Unknown tool");
  mocks.requireActor.mockRejectedValueOnce(new ApiError(401, "unauthorized", "bad"));
  const bad = await post(rpc("ping"), key);
  expect(bad.status).toBe(401);
  expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
  expect((await bad.json()).error).toBe("Invalid Bearer agent key");
  expect((await post(rpc("ping"), { authorization: "Basic abc" })).status).toBe(200);
});

it("keyless methods are rate limited per IP: 429 past the cap, a keyed call is not", async () => {
  const from = "203.0.113.77";
  let last = 200;
  for (let i = 0; i < 61; i++) last = (await post(rpc("ping"), {}, from)).status;
  expect(last).toBe(429);
  expect((await post(rpc("ping"), {}, from)).headers.get("retry-after")).toBeTruthy();
  expect((await post(rpc("ping"), key, from)).status).toBe(200);
  expect((await post(rpc("tools/call", { name: "x" }), {}, from)).status).toBe(401);
});

it("every keyless tool's run throws, so nothing can execute keyless", async () => {
  const { describeTools } = await import("@/lib/mcp/keyless");
  const tools = Object.values(describeTools());
  expect(tools.length).toBeGreaterThan(0);
  for (const tool of tools) await expect(tool.run({})).rejects.toThrow();
});
