import { beforeEach, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "@/lib/alerts/person";
import { escalatePages } from "./pager";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("@/lib/alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("@/lib/mutes", () => ({ alertMuted: vi.fn().mockResolvedValue(false) }));
vi.mock("@/lib/ignores", () => ({ ignoredKeys: vi.fn().mockResolvedValue(new Set()) }));

const dialect = new PgDialect();
const NOW = Date.parse("2026-12-03T12:00:00Z");
const pagedAt = new Date(NOW - 20 * 60_000).toISOString();
const pagedEvent = { name: "pager.paged", userId: "user-1", createdAt: new Date(pagedAt), properties: { jobId: "job-1", project: "owner/repo", alertKey: "k1", at: pagedAt } };
const judgedJob = { id: "job-1", userId: "user-1", name: "Nightly", project: "owner/repo", status: "down", lastNote: null, alertMode: null };

/** The job row at the moment the escalation alert is written. */
let atInsert: { alertMode: string | null } | null;
let alertRows: unknown[];

const db = {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    if (table === schema.events) return Promise.resolve([pagedEvent]);
    if (table === schema.checkinJobs) return Promise.resolve([judgedJob]);
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  insert: (table: unknown) => ({ values: (v: unknown) => {
    if (table === schema.events) return Promise.resolve();
    alertRows.push(v);
    return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-2" }] }) };
  } }),
  execute: async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    if (!/insert into "alerts"/i.test(q.sql)) throw new Error(`unexpected statement: ${q.sql}`);
    const writes = atInsert !== null && atInsert.alertMode !== "log_only" && q.params.includes("job-1") && q.params.includes("user-1");
    if (writes) alertRows.push({ key: `pager_escalated:job-1:${pagedAt}` });
    return { rows: [{ id: writes ? "alert-2" : null, alert_mode: atInsert?.alertMode ?? null, found: atInsert !== null }] };
  },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  atInsert = { alertMode: null };
  alertRows = [];
  vi.clearAllMocks();
  vi.stubEnv("SPOOKY_PAGER_GITHUB", "on");
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

it("escalation: job deleted before the insert gives zero alert rows and no dispatch", async () => {
  atInsert = null;
  expect(await escalatePages(NOW)).toBe(0);
  expect(alertRows).toEqual([]);
  expect(deliverToPerson).not.toHaveBeenCalled();
});

it("escalation: job switched to log_only before the insert gives zero alert rows and no dispatch", async () => {
  atInsert = { alertMode: "log_only" };
  expect(await escalatePages(NOW)).toBe(0);
  expect(alertRows).toEqual([]);
  expect(deliverToPerson).not.toHaveBeenCalled();
});

it("escalation: a job that still alerts gets one row and one dispatch", async () => {
  expect(await escalatePages(NOW)).toBe(1);
  expect(alertRows).toHaveLength(1);
  expect(deliverToPerson).toHaveBeenCalledTimes(1);
});
