import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";

const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), handle: vi.fn() }));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));

vi.mock("@/lib/mcp/protocol", async (original) => {
  const real = await original<typeof import("@/lib/mcp/protocol")>();
  return { ...real, handleJsonRpc: (...args: Parameters<typeof real.handleJsonRpc>) => { if (Array.isArray(safeParse(args[0]))) mocks.handle(); return real.handleJsonRpc(...args); } };
});
const safeParse = (raw: string) => { try { return JSON.parse(raw); } catch { return null; } };

import { POST } from "./route";
import { toolsFor } from "@/lib/mcp/tools";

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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(full);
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
  expect(res.headers.get("www-authenticate")).toBe("Bearer");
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

it("keyless tools/list equals tools/list for a key with every scope, with no per-user text", async () => {
  const keyless = (await (await post(rpc("tools/list"))).json()).result.tools;
  const keyed = (await (await post(rpc("tools/list"), key)).json()).result.tools;
  expect(keyless).toEqual(keyed);
  expect(keyless.map((t: { name: string }) => t.name)).toEqual(Object.keys(toolsFor(full)));
});

it("keyed behavior is unchanged: key works, bad key is 401, tools/call runs", async () => {
  expect((await post(init, key)).status).toBe(200);
  const call = await (await post(rpc("tools/call", { name: "nope" }), key)).json();
  expect(call.error.message).toBe("Unknown tool");
  mocks.requireActor.mockRejectedValueOnce(new ApiError(401, "unauthorized", "bad"));
  const bad = await post(rpc("ping"), key);
  expect(bad.status).toBe(401);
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
