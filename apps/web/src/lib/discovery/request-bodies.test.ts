import { describe, expect, it, vi } from "vitest";
import { PUBLIC_API_REGISTRY } from "./openapi";

const database = vi.hoisted(() => ({ calls: 0 }));

vi.mock("next/server", () => ({ connection: async () => undefined, after: () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "test", via: "session", scopes: ["read", "write", "approve"], label: "test" }) }));
vi.mock("@/lib/analytics/server", () => ({ track: async () => undefined }));
vi.mock("@/lib/alerts/channels", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/alerts/channels")>(), addChannel: async () => ({ ok: true, channel: {} }) }));
vi.mock("@/db", async (importOriginal) => ({ ...await importOriginal<typeof import("@/db")>(), getDb: () => { database.calls++; throw new Error("Reached database after body validation"); } }));

type Handler = (req: Request, ctx: { params: Promise<{ id: string; vendorKey: string }> }) => Promise<Response>;
type Route = { POST?: Handler; PATCH?: Handler; PUT?: Handler; DELETE?: Handler };

const cases: { method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; route: () => Promise<Route>; body: Record<string, unknown> }[] = [
  { method: "POST", path: "/api/v1/agent-first", route: () => import("@/app/api/v1/agent-first/route"), body: { on: true } },
  { method: "POST", path: "/api/v1/alert-channels", route: () => import("@/app/api/v1/alert-channels/route"), body: { kind: "ntfy", target: "spookytesttopic1234567890" } },
  { method: "PATCH", path: "/api/v1/alert-channels/{id}", route: () => import("@/app/api/v1/alert-channels/[id]/route"), body: { project: null } },
  { method: "POST", path: "/api/v1/api-keys", route: () => import("@/app/api/v1/api-keys/route"), body: {} },
  { method: "POST", path: "/api/v1/checkins", route: () => import("@/app/api/v1/checkins/route"), body: { name: "Watch job", periodMinutes: 60 } },
  { method: "POST", path: "/api/v1/checkins/claim", route: () => import("@/app/api/v1/checkins/claim/route"), body: { code: "claim-code", preview: true } },
  { method: "POST", path: "/api/v1/checkins/unclaimed", route: () => import("@/app/api/v1/checkins/unclaimed/route"), body: { name: "Watch job", periodMinutes: 60 } },
  { method: "PATCH", path: "/api/v1/checkins/{id}", route: () => import("@/app/api/v1/checkins/[id]/route"), body: {} },
  { method: "POST", path: "/api/v1/checkins/{id}/public-status", route: () => import("@/app/api/v1/checkins/[id]/public-status/route"), body: { on: true } },
  { method: "POST", path: "/api/v1/checks/{id}/merge/decline", route: () => import("@/app/api/v1/checks/[id]/merge/decline/route"), body: { note: "Rule did not hold" } },
  { method: "POST", path: "/api/v1/checks/{id}/report", route: () => import("@/app/api/v1/checks/[id]/report/route"), body: { outcome: "could_not_fix" } },
  { method: "POST", path: "/api/v1/device/token", route: () => import("@/app/api/v1/device/token/route"), body: { deviceCode: "x".repeat(40) } },
  { method: "PATCH", path: "/api/v1/expirations/{id}", route: () => import("@/app/api/v1/expirations/[id]/route"), body: {} },
  { method: "POST", path: "/api/v1/findings/{id}", route: () => import("@/app/api/v1/findings/[id]/route"), body: { status: "open" } },
  { method: "PUT", path: "/api/v1/me/marketing", route: () => import("@/app/api/v1/me/marketing/route"), body: { optIn: true } },
  { method: "POST", path: "/api/v1/public-feed", route: () => import("@/app/api/v1/public-feed/route"), body: { on: true } },
  { method: "POST", path: "/api/v1/quiet", route: () => import("@/app/api/v1/quiet/route"), body: { start: "now", end: new Date(Date.now() + 60_000).toISOString(), reason: "test" } },
  { method: "DELETE", path: "/api/v1/quiet", route: () => import("@/app/api/v1/quiet/route"), body: { id: "00000000-0000-4000-8000-000000000000" } },
  { method: "POST", path: "/api/v1/vendors/{vendorKey}/scope", route: () => import("@/app/api/v1/vendors/[vendorKey]/scope/route"), body: { scope: "work" } },
];

const concrete = (path: string) => path.replace("{id}", "00000000-0000-4000-8000-000000000000").replace("{vendorKey}", "stripe");
const context = { params: Promise.resolve({ id: "00000000-0000-4000-8000-000000000000", vendorKey: "stripe" }) };

describe("request bodies without a standalone parser", () => {
  it.each(cases)("$method $path accepts its documented body and rejects omitted required fields", async ({ method, path, route, body }) => {
    const operation = PUBLIC_API_REGISTRY[path as keyof typeof PUBLIC_API_REGISTRY] as Record<string, { requestBody?: { required: boolean; content: { "application/json": { schema: { required?: readonly string[]; anyOf?: readonly { required: readonly string[] }[] } } } } }>;
    const documented = operation[method.toLowerCase()].requestBody;
    expect(documented).toBeDefined();
    const handler = (await route())[method]!;
    const post = (value?: Record<string, unknown>) => handler(new Request(`https://spookyparticles.com${concrete(path)}`, {
      method, ...(value === undefined ? {} : { body: JSON.stringify(value), headers: { "content-type": "application/json" } }),
    }), context);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      database.calls = 0;
      const accepted = await post(body);
      expect(accepted.status, `${method} ${path} full body`).not.toBe(400);
      if (accepted.status === 500) expect(database.calls, `${method} ${path} reached persistence`).toBeGreaterThan(0);
      for (const field of documented?.content["application/json"].schema.required ?? []) {
        const missing = { ...body };
        delete missing[field];
        expect((await post(missing)).status, `${method} ${path} missing ${field}`).toBe(400);
      }
      const withoutBody = await post();
      if (documented?.required === false) expect(withoutBody.status, `${method} ${path} without body`).not.toBe(400);
      else expect(withoutBody.status, `${method} ${path} without body`).toBe(400);
      if (documented?.content["application/json"].schema.anyOf?.length) {
        const common = Object.fromEntries((documented.content["application/json"].schema.required ?? []).map((field) => [field, body[field]]));
        expect((await post(common)).status, `${method} ${path} missing all alternatives`).toBe(400);
      }
    } finally { log.mockRestore(); }
  });
});
