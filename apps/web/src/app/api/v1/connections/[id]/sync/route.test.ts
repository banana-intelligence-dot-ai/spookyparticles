import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";

const mock = vi.hoisted(() => ({ enabled: true, retries: 0, inserted: 0, resync: vi.fn(), owned: true, order: [] as string[], lock: "" }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "u1", label: "user:u1" }) }));
vi.mock("@/lib/first-run-rollout", () => ({ firstRunEnabledFor: async () => mock.enabled }));
vi.mock("@/lib/connection-resync", () => ({ resyncConnection: mock.resync }));
vi.mock("@/lib/connections", () => ({ getConnection: async (_id: string, userId?: string) => (mock.owned && userId === "u1" ? { id: "c1" } : null) }));
vi.mock("@/db", () => {
  const tx = {
    execute: async (q: unknown) => { mock.order.push("lock"); mock.lock = new PgDialect().sqlToQuery(q as never).sql; },
    select: () => ({ from: () => ({ where: async () => { mock.order.push("count"); return [{ n: mock.retries }]; } }) }),
    insert: () => ({ values: async () => { mock.order.push("insert"); mock.inserted++; } }),
  };
  return { getDb: () => ({ ...tx, transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) }), schema: { usageEvents: { userId: "u", event: "e", createdAt: "c", props: "p" } } };
});
vi.mock("@/lib/vercel-install-checkins", () => ({ MAX_INSTALL_CRONS: 500 }));
vi.mock("@/lib/vercel-integration", () => ({ readVercelInstallMeta: () => null }));

import { POST } from "./route";

const call = (retry: boolean) => POST(new Request(`http://x/api/v1/connections/c1/sync${retry ? "?retry=first-run" : ""}`, { method: "POST" }), { params: Promise.resolve({ id: "c1" }) });

describe("POST /api/v1/connections/:id/sync?retry=first-run", () => {
  beforeEach(() => { mock.enabled = true; mock.inserted = 0; mock.owned = true; mock.order = []; mock.lock = ""; mock.resync.mockReset(); mock.resync.mockResolvedValue({ syncRunning: true }); });

  it("retries 1 to 3 in the hour go through and are counted", async () => {
    for (const had of [0, 1, 2]) {
      mock.retries = had;
      expect((await call(true)).status).toBe(202);
    }
    expect(mock.inserted).toBe(3);
    expect(mock.resync).toHaveBeenCalledTimes(3);
  });

  it("retry 4 in the hour gets 429 and starts nothing", async () => {
    mock.retries = 3;
    const res = await call(true);
    expect(res.status).toBe(429);
    expect(mock.resync).not.toHaveBeenCalled();
    expect(mock.inserted).toBe(0);
  });

  it("counts and inserts under one advisory lock on the user and connection, so two at once cannot both pass", async () => {
    mock.retries = 0;
    await call(true);
    expect(mock.order).toEqual(["lock", "count", "insert"]);
    expect(mock.lock).toMatch(/pg_advisory_xact_lock/);
  });

  it("checks the connection is the caller's before counting anything", async () => {
    mock.owned = false;
    const res = await call(true);
    expect(res.status).toBe(404);
    expect(mock.order).toEqual([]);
    expect(mock.inserted).toBe(0);
  });

  it("a plain sync is never counted or capped", async () => {
    mock.retries = 99;
    expect((await call(false)).status).toBe(202);
    expect(mock.inserted).toBe(0);
  });

  it("for an account outside the rollout the retry flag is a plain sync, whatever the client sends", async () => {
    mock.enabled = false;
    mock.retries = 0;
    const res = await POST(new Request("http://x/api/v1/connections/c1/sync?retry=first-run&email=me%2Bspookytest%40x.com&spookytest=1", { method: "POST", headers: { "x-spookytest": "1", cookie: "spookytest=1" }, body: JSON.stringify({ email: "me+spookytest@x.com", rollout: "all" }) }), { params: Promise.resolve({ id: "c1" }) });
    expect(res.status).toBe(202);
    expect(mock.order).toEqual([]);
    expect(mock.inserted).toBe(0);
    expect(mock.resync).toHaveBeenCalledWith("u1", "c1", "user:u1");
  });
});
