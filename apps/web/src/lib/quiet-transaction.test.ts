import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", () => ({ appendAudit: vi.fn(async () => {}) }));

import { setQuiet } from "./quiet";

afterEach(() => vi.useRealTimers());

it("locks before the guarded insert inside one transaction", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const order: string[] = [];
  const tx = {
    execute: async (statement: unknown) => {
      const text = JSON.stringify(statement);
      order.push(text.includes("pg_advisory_xact_lock") ? "lock" : "insert");
      return { rows: [{ id: "quiet-new" }] };
    },
  };
  const db = {
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { order.push("begin"); const result = await run(tx); order.push("commit"); return result; }),
    insert: () => ({ values: async () => [] }),
    select: () => ({ from: () => ({ where: async () => [] }) }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);

  await expect(setQuiet({ userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" }, {
    start: "now", end: "2026-12-01T13:00:00Z", reason: "Focus",
  })).resolves.toMatchObject({ quiet: false });
  expect(order).toEqual(["begin", "lock", "insert", "commit"]);
  expect(db.transaction).toHaveBeenCalledOnce();
});
