import { expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { executeDueDeletions } from "./purge";

it("runs the account deletion statements in their original order in one transaction", async () => {
  const order: unknown[] = [];
  const request = { id: "request-1", userId: "owner-1" };
  let deletionReads = 0;
  const select = () => ({ from: (table: unknown) => ({ where: async () => table === schema.deletionRequests ? deletionReads++ === 0 ? [request] : [] : table === schema.user ? [{ email: "owner@example.test" }] : [] }) });
  const tx = {
    select,
    delete: (table: unknown) => ({ where: () => ({ returning: async () => { order.push(table); return [{ id: "one" }]; } }) }),
    update: (table: unknown) => ({ set: () => ({ where: () => ({ returning: async () => { order.push(table); return [{ id: "one" }]; } }) }) }),
  };
  const db = {
    select,
    delete: () => ({ where: () => ({ returning: async () => [] }) }),
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { order.push("begin"); const result = await run(tx); order.push("commit"); return result; }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);

  expect(await executeDueDeletions(Date.parse("2026-11-17T12:00:00Z"))).toEqual({ accounts: 1, rows: 21 });
  expect(order).toEqual([
    "begin",
    schema.checkinPings, schema.checkinJobs, schema.alertChannels, schema.alerts, schema.alertSettings,
    schema.apiKeys, schema.usageEvents, schema.events, schema.userRefs, schema.modelUsage,
    schema.findings, schema.edges, schema.nodes, schema.receipts, schema.messages,
    schema.syncRuns, schema.connections, schema.verification, schema.session, schema.account,
    schema.user, schema.deletionRequests,
    "commit",
  ]);
  expect(db.transaction).toHaveBeenCalledOnce();
});
