import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";

const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), recordAgentUse: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: mocks.recordAgentUse }));
import { GET, POST } from "./route";
import { POST as legacyPost } from "../api/mcp/route";

const actor = { userId: "u", via: "api_key" as const, scopes: ["read", "write", "approve"] as ("read" | "write" | "approve")[], label: "api_key:k" };
const rpc = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });
const request = (body: unknown, authorization?: string) => new Request("https://spookyparticles.com/mcp", {
  method: "POST", headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
  body: typeof body === "string" ? body : JSON.stringify(body),
});
const challenge = 'Bearer resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource/mcp"';
beforeEach(() => { vi.clearAllMocks(); mocks.requireActor.mockResolvedValue(actor); });

it("refuses every keyless POST before reading or parsing its body", async () => {
  for (const body of [rpc("initialize"), rpc("tools/list"), rpc("ping"), { jsonrpc: "2.0", method: "notifications/initialized" }, [rpc("ping")], "{bad", ""]) {
    const res = await POST(request(body), undefined);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(challenge);
  }
  expect(mocks.requireActor).not.toHaveBeenCalled();
});

it("refuses invalid keyed POST and keyless GET, but GET with a good key is 405", async () => {
  mocks.requireActor.mockRejectedValueOnce(new ApiError(401, "invalid_api_key", "bad"));
  const bad = await POST(request(rpc("ping"), "Bearer sp_bad"), undefined);
  expect(bad.status).toBe(401);
  expect(bad.headers.get("www-authenticate")).toBe(`${challenge}, error="invalid_token"`);
  const noGet = await GET(new Request("https://spookyparticles.com/mcp"), undefined);
  expect(noGet.status).toBe(401);
  expect(noGet.headers.get("www-authenticate")).toBe(challenge);
  const cookie = await GET(new Request("https://spookyparticles.com/mcp", { headers: { cookie: "session=valid", authorization: "" } }), undefined);
  expect(cookie.status).toBe(401);
  expect(cookie.headers.get("www-authenticate")).toBe(`${challenge}, error="invalid_token"`);
  expect((await GET(new Request("https://spookyparticles.com/mcp", { headers: { authorization: "Bearer sp_old" } }), undefined)).status).toBe(405);
});

it("lists six tools and rejects old aliases", async () => {
  const headers = "Bearer sp_old";
  const listed = await (await POST(request(rpc("tools/list"), headers), undefined)).json();
  expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toEqual(["breaks", "projects", "fixes", "releases", "watches", "alerts"]);
  for (const name of ["delete_job", "revoke_connection", "create_api_key", "project_status"]) {
    const res = await (await POST(request(rpc("tools/call", { name, arguments: {} }), headers), undefined)).json();
    expect(res.error.message).toBe("Unknown tool");
  }
});

it("returns the same keyed answers for initialize, tools/list, and listed calls", async () => {
  for (const body of [rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Claude", version: "1" } }),
    rpc("tools/list"), rpc("tools/call", { name: "projects", arguments: { action: "status" } })]) {
    const strict = await POST(request(body, "Bearer sp_old"), undefined);
    const legacy = await legacyPost(new Request("https://spookyparticles.com/api/mcp", { method: "POST",
      headers: { authorization: "Bearer sp_old", "content-type": "application/json" }, body: JSON.stringify(body) }), undefined);
    expect(strict.status).toBe(legacy.status);
    const [now, before] = [await strict.json(), await legacy.json()];
    // The one intended difference: checks have no fallback workflow here.
    for (const tool of before.result?.tools ?? []) for (const action of tool.inputSchema.oneOf ?? []) delete action.properties.fallback;
    expect(now).toEqual(before);
  }
});

it("does not offer or accept a fallback workflow on a check, and /api/mcp still does", async () => {
  const listed = JSON.stringify(await (await POST(request(rpc("tools/list"), "Bearer sp_old"), undefined)).json());
  expect(listed).not.toContain("fallback");
  const fallback = { repo: "a/b", workflow: "deploy.yml", ref: "main" };
  for (const args of [{ action: "update", job_id: "00000000-0000-4000-8000-000000000000", fallback }, { action: "create", name: "n", fallback }, { action: "update", job_id: "00000000-0000-4000-8000-000000000000", fallback: null }]) {
    const res = await (await POST(request(rpc("tools/call", { name: "watches", arguments: args }), "Bearer sp_old"), undefined)).json();
    expect(res.error.message).toBe("Unexpected tool argument");
  }
  const old = await (await legacyPost(new Request("https://spookyparticles.com/api/mcp", { method: "POST", headers: { authorization: "Bearer sp_old" }, body: JSON.stringify(rpc("tools/list")) }), undefined)).json();
  expect(JSON.stringify(old)).toContain("fallback");
});

it("GET with a key that lacks read access answers 403", async () => {
  mocks.requireActor.mockRejectedValueOnce(new ApiError(403, "missing_scope", "no read"));
  expect((await GET(new Request("https://spookyparticles.com/mcp", { headers: { authorization: "Bearer sp_old" } }), undefined)).status).toBe(403);
});
