import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { auditInsert } from "@/lib/audit";
import { fakeDb } from "@/test/fake-db";
import { toolsFor } from "@/lib/mcp/tools";
import { WRITE_ROUTE_TOOLS } from "@/lib/mcp/coverage";
import type { Actor } from "@/lib/actor";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const mocks = vi.hoisted(() => ({ requireActor: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn(), auditInsert: vi.fn(async () => undefined) }));

import { GET, PATCH } from "./route";

const actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const url = "https://spookyparticles.com/api/v1/alert-settings";
const request = (method: string, body?: unknown) => new Request(url, {
  method, headers: { authorization: "Bearer sp_test_key", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

let row: Record<string, unknown> | null = null;
beforeEach(() => {
  vi.clearAllMocks();
  row = null;
  mocks.requireActor.mockResolvedValue(actor);
  vi.mocked(getDb).mockReturnValue(fakeDb((q) => {
    if (q.table !== schema.alertSettings) return [];
    if (q.op === "select") return row ? [row] : [];
    if (q.op === "insert") row = { ...(row ?? { notifyLevel: "needs_me", accountEmail: true, digest: false, deployFailed: true, dailyDigest: true }), ...(q.values as object), ...((q as { set?: object }).set ?? {}) };
    return [];
  }).db as never);
});

describe("/api/v1/alert-settings (fails on master)", () => {
  it("GET returns the defaults with no row", async () => {
    const r = await GET(request("GET"), undefined);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ notify_level: "needs_me", account_email: true, digest: false, deploy_failed: true });
    expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "read");
  });

  it("PATCH validates the level", async () => {
    const r = await PATCH(request("PATCH", { notify_level: "loud" }), undefined);
    expect(r.status).toBe(400);
    expect(auditInsert).not.toHaveBeenCalled();
  });

  it("PATCH writes the audit and GET returns the new values", async () => {
    const r = await PATCH(request("PATCH", { notify_level: "everything", digest: true }), undefined);
    expect(r.status).toBe(200);
    expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "write");
    expect(auditInsert).toHaveBeenCalledWith(expect.objectContaining({ action: "alert_settings.updated", actor: "api_key:key-1", before: expect.objectContaining({ notify_level: "needs_me" }), after: expect.objectContaining({ notify_level: "everything", digest: true }) }), expect.anything());
    const g = await GET(request("GET"), undefined);
    expect(await g.json()).toEqual({ notify_level: "everything", account_email: true, digest: true, deploy_failed: true });
  });
});

describe("MCP (fails on master)", () => {
  it("offers get_alert_settings and update_alert_settings and maps the PATCH route", () => {
    const tools = toolsFor({ userId: "test", via: "api_key", scopes: ["read", "write"], label: "test" } as Actor);
    expect(tools.get_alert_settings).toBeDefined();
    expect(tools.update_alert_settings).toBeDefined();
    expect(WRITE_ROUTE_TOOLS["PATCH alert-settings"]).toEqual({ tools: ["update_alert_settings"] });
  });
});
