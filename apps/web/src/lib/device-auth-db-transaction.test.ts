import { expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./analytics/server", () => ({ track: vi.fn(async () => {}) }));
vi.mock("./env", () => ({ appUrl: () => "https://example.test" }));

import { deviceHandlers } from "./device-auth-db";

it("takes the advisory lock first for both device start and decision transactions", async () => {
  const calls: string[] = [];
  const verificationRows: { identifier: string; value: string; expiresAt: Date }[] = [];
  let reads = 0;
  const tx = {
    execute: async (statement: unknown) => {
      const text = JSON.stringify(statement);
      calls.push(text.includes("pg_advisory_xact_lock") ? "lock" : text.includes("insert into verification") ? "start" : "decision");
      return { rows: [{ id: "saved" }] };
    },
  };
  const db = {
    select: () => ({ from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => {
      reads += 1;
      if (reads === 1) return [];
      const row = verificationRows[reads === 2 ? 1 : 0];
      return [{ value: row.value, expiresAt: row.expiresAt }];
    } }) }) }) }),
    insert: () => ({ values: async (rows: typeof verificationRows) => { verificationRows.push(...rows); } }),
    delete: () => ({ where: async () => {} }),
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { calls.push("begin"); const result = await run(tx); calls.push("commit"); return result; }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);

  const started = await deviceHandlers.start(new Request("https://example.test/device", { method: "POST", body: JSON.stringify({ client: "codex", machine: "laptop", access: "read" }) }));
  expect(started.status).toBe(200);
  const { userCode } = await started.json();
  expect(await deviceHandlers.decide({ userId: "owner-1", via: "session", scopes: ["read", "write"], label: "user:owner-1" }, userCode, true)).toMatchObject({ status: "approved" });
  expect(calls).toEqual(["begin", "lock", "start", "commit", "begin", "lock", "decision", "commit"]);
  expect(db.transaction).toHaveBeenCalledTimes(2);
});
