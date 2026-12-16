import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ inserts: 0, rows: [{ id: "e1" }] as { id: string }[], values: undefined as unknown }));
vi.mock("@/db", () => ({
  getDb: () => ({ insert: () => ({ values: (v: unknown) => { db.inserts++; db.values = v; return { onConflictDoNothing: () => ({ returning: async () => db.rows }) }; } }) }),
  schema: { usageEvents: { id: "id" } },
}));
vi.mock("@/lib/vercel-install-checkins", () => ({ MAX_INSTALL_CRONS: 500 }));
vi.mock("@/lib/vercel-integration", () => ({ readVercelInstallMeta: () => null }));

import { cronKey, recordFirstRunAutowatch, watchedFromKeys } from "./first-run-autowatch";

const job = (name: string, projectId: string | null, path: string | null, status = "up") => ({ name, vercelProjectId: projectId, path, status });

describe("recordFirstRunAutowatch", () => {
  it("writes one event whose keys are the crons, once per identity", async () => {
    const wrote = await recordFirstRunAutowatch({ userId: "u", connectionId: "c", crons: [{ projectId: "p1", path: "/a" }, { projectId: "p1", path: "/a" }, { projectId: "p2", path: "/b" }] });
    expect(wrote).toBe(true);
    expect((db.values as { props: unknown }).props).toEqual({ connectionId: "c", count: 2, keys: ["p1:/a", "p2:/b"] });
  });
  it("returns false when the index already holds the event (a reconnect)", async () => {
    db.rows = [];
    expect(await recordFirstRunAutowatch({ userId: "u", connectionId: "c", crons: [{ projectId: "p1", path: "/a" }] })).toBe(false);
  });
  it("writes nothing for zero crons", async () => {
    db.inserts = 0;
    expect(await recordFirstRunAutowatch({ userId: "u", connectionId: "c", crons: [] })).toBe(false);
    expect(db.inserts).toBe(0);
  });
  it("caps the list at 500 keys", async () => {
    db.rows = [{ id: "e" }];
    await recordFirstRunAutowatch({ userId: "u", connectionId: "c", crons: Array.from({ length: 600 }, (_, i) => ({ projectId: "p", path: `/c${i}` })) });
    expect(((db.values as { props: { keys: string[] } }).props.keys).length).toBe(500);
  });
});

describe("watchedFromKeys", () => {
  const keys = [cronKey("p1", "/a"), cronKey("p2", "/b")];
  it("lists exactly the jobs the keys name, and count equals the list", () => {
    const r = watchedFromKeys(keys, [job("one", "p1", "/a"), job("two", "p2", "/b"), job("other", "p3", "/c"), job("manual", null, null)]);
    expect(r).toEqual({ count: 2, jobs: ["one", "two"] });
  });
  it("skips retired jobs and counts an identity once", () => {
    const r = watchedFromKeys(keys, [job("one", "p1", "/a", "retired"), job("one-live", "p1", "/a"), job("dup", "p1", "/a"), job("two", "p2", "/b")]);
    expect(r).toEqual({ count: 2, jobs: ["one-live", "two"] });
  });
  it("is unmoved by which connection holds a job: identity only", () => {
    expect(watchedFromKeys(keys, [{ ...job("one", "p1", "/a"), vercelConnectionId: "moved" } as never]).count).toBe(1);
  });
});
