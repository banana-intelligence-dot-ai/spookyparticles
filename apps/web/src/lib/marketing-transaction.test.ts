import { expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { setMarketing } from "./marketing";

it("updates consent and writes its audit row in that order inside one transaction", async () => {
  const order: string[] = [];
  const now = new Date("2026-11-17T12:00:00Z");
  const row = { email: "owner@example.test", optInAt: null, optOutAt: null };
  const tx = {
    update: (table: unknown) => {
      expect(table).toBe(schema.user);
      return { set: (change: unknown) => ({ where: async () => { expect(change).toEqual({ marketingOptInAt: now }); order.push("consent"); } }) };
    },
    insert: (table: unknown) => {
      expect(table).toBe(schema.auditLog);
      return { values: async (value: { action: string }) => { expect(value.action).toBe("account.marketing_opt_in"); order.push("audit"); } };
    },
  };
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { order.push("begin"); const result = await run(tx); order.push("commit"); return result; }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);

  const result = await setMarketing({ userId: "owner-1", label: "user:owner-1" }, true, now);
  expect(result.optedIn).toBe(true);
  expect(order).toEqual(["begin", "consent", "audit", "commit"]);
  expect(db.transaction).toHaveBeenCalledOnce();
});
