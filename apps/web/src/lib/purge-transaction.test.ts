import { expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { executeDueDeletions } from "./purge";

it("deleting an account leaves no unclaimed row it claimed", async () => {
  const order: unknown[] = [];
  let unclaimedWhere: SQL | null = null;
  const request = { id: "request-1", userId: "owner-1" };
  let deletionReads = 0;
  const select = () => ({ from: (table: unknown) => ({ where: async () => table === schema.deletionRequests ? deletionReads++ === 0 ? [request] : [] : table === schema.user ? [{ email: "owner@example.test" }] : [] }) });
  const tx = {
    select,
    delete: (table: unknown) => ({ where: (where: SQL) => ({ returning: async () => {
      order.push(table);
      if (table === schema.unclaimedCheckins) unclaimedWhere = where;
      return [{ id: "one" }];
    } }) }),
    update: (table: unknown) => ({ set: () => ({ where: () => ({ returning: async () => { order.push(table); return [{ id: "one" }]; } }) }) }),
  };
  const db = {
    select,
    delete: () => ({ where: () => ({ returning: async () => [] }) }),
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => { order.push("begin"); const result = await run(tx); order.push("commit"); return result; }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);

  expect(await executeDueDeletions(Date.parse("2026-11-17T12:00:00Z"))).toEqual({ accounts: 1, rows: 22 });
  expect(order).toEqual([
    "begin",
    schema.checkinPings, schema.checkinJobs, schema.alertChannels, schema.alerts, schema.alertSettings,
    schema.apiKeys, schema.usageEvents, schema.events, schema.userRefs, schema.modelUsage,
    schema.findings, schema.edges, schema.nodes, schema.receipts, schema.messages,
    schema.syncRuns, schema.connections, schema.verification, schema.session, schema.account,
    schema.unclaimedCheckins, schema.user, schema.deletionRequests,
    "commit",
  ]);
  expect(order.indexOf(schema.unclaimedCheckins)).toBeLessThan(order.indexOf(schema.user));
  const query = new PgDialect().sqlToQuery(unclaimedWhere!);
  expect(query.sql).toContain('"unclaimed_checkins"."claimed_by" = $1');
  expect(query.params).toEqual([request.userId]);
  expect(db.transaction).toHaveBeenCalledOnce();
});
