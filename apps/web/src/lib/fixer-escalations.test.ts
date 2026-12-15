import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { deliverToAll } from "./alerts/channels";
import { deliverToPerson } from "./alerts/person";
import { escalateAgentAlerts } from "./agent-first";
import { escalatePages } from "./pager";
import { ignoredKeys } from "./ignores";
import { alertMuted } from "./mutes";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./alerts/channels", () => ({ deliverToAll: vi.fn(), matchesProject: (a: string, b: string) => a === b }));
vi.mock("./audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./ignores", () => ({ ignoredKeys: vi.fn() }));
vi.mock("./mutes", () => ({ alertMuted: vi.fn() }));
vi.mock("./env", () => ({ appUrl: () => "https://spooky.example" }));

const dialect = new PgDialect();
const now = Date.parse("2026-12-02T12:00:00Z");
const job = { id: "job-1", userId: "user-1", name: "Nightly", project: "owner/repo", status: "down", lastNote: null, alertMode: "fixer_only" };
const held = { id: "alert-1", userId: "user-1", subject: "Nightly failed", payload: { jobId: "job-1", deferred: "agent" }, createdAt: new Date(now - 31 * 60_000) };
const alreadyConsumed = { ...held, id: "alert-2", payload: { ...held.payload, held: "emailed" } };
const pagedAt = new Date(now - 16 * 60_000).toISOString();
const paged = { name: "pager.paged", userId: "user-1", properties: { jobId: "job-1", project: "owner/repo", alertKey: "first", at: pagedAt }, createdAt: new Date(pagedAt) };
let mode: "normal" | "fixer_only" = "fixer_only";

function query(predicate: SQL) { return dialect.sqlToQuery(predicate); }
let alertRows: ({ id: string; payload: Record<string, unknown>; consumed: boolean } & Record<string, unknown>)[] = [];
let events: typeof paged[] = [];
let alertUpdates: { id: string; value: unknown }[] = [];
const db = {
  select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => {
    const q = query(predicate);
    if (table === schema.alerts) return { limit: async () => q.sql.includes("deferred") && q.sql.includes("held") ? alertRows.filter((row) => row.payload.deferred === "agent" && row.payload.held == null && !row.consumed) : [] };
    if (table === schema.checkinJobs) {
      const found = q.params.includes("job-1") && (!q.sql.includes('"checkin_jobs"."user_id"') || q.params.includes("user-1")) ? [{ ...job, alertMode: mode }] : [];
      return { limit: async () => found, then: (resolve: (rows: typeof job[]) => void) => resolve(found) };
    }
    if (table === schema.events) return Promise.resolve(q.params.includes("pager.paged") && q.params.includes("pager.escalated") ? events : []);
    if (table === schema.user) return { limit: async () => q.params.includes("user-1") ? [{ email: "person@example.com" }] : [] };
    throw new Error("unexpected select");
  } }) }),
  insert: (table: unknown) => ({ values: (value: Record<string, unknown>) => {
    if (table === schema.events) { events.push(value as typeof paged); return Promise.resolve(); }
    if (table === schema.alerts) {
      alertRows.push({ ...value, id: "page-alert", payload: value.payload as Record<string, unknown>, consumed: false });
      return { onConflictDoNothing: () => ({ returning: async () => [{ id: "page-alert" }] }) };
    }
    throw new Error("unexpected insert");
  } }),
  // The job alert's one conditional insert: user, kind, key, to, subject, payload follow the job and user ids.
  execute: async (statement: SQL) => {
    const { params } = query(statement);
    const [jobId, , userId, kind, key, to, subject, payload] = params as string[];
    if (jobId !== job.id || userId !== job.userId) return { rows: [{ id: null, found: false, alert_mode: null }] };
    alertRows.push({ userId, kind, key, to, subject, id: "page-alert", payload: JSON.parse(payload) as Record<string, unknown>, consumed: false });
    return { rows: [{ id: "page-alert", found: true, alert_mode: mode }] };
  },
  update: (table: unknown) => ({ set: (value: unknown) => ({ where: async (predicate: SQL) => {
    if (table === schema.alerts) {
      const q = query(predicate);
      if (!q.sql.includes('"alerts"."id"')) return;
      for (const row of alertRows.filter((candidate) => q.params.includes(candidate.id))) {
        row.consumed = true;
        alertUpdates.push({ id: row.id, value });
      }
    }
  } }) }),
};

beforeEach(() => {
  vi.clearAllMocks();
  alertRows = [{ ...held, consumed: false }, { ...alreadyConsumed, consumed: false }];
  mode = "fixer_only";
  alertUpdates = [];
  events = [paged];
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(deliverToAll).mockResolvedValue([{ kind: "email", label: "account email", ok: true }]);
  vi.mocked(ignoredKeys).mockResolvedValue(new Set());
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.stubEnv("SPOOKY_PAGER_GITHUB", "on");
});

describe("fixer only escalations", () => {
  it("sends the 30-minute held alert with its job ID and consumes it after suppression", async () => {
    expect(await escalateAgentAlerts(now)).toEqual({ emailed: 1, resolved: 0 });
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(alertUpdates.map(({ id }) => id)).toEqual(["alert-1"]);
    expect(alertRows.slice(0, 2).map(({ id, consumed }) => ({ id, consumed }))).toEqual([
      { id: "alert-1", consumed: true },
      { id: "alert-2", consumed: false },
    ]);
    mode = "normal";
    expect(await escalateAgentAlerts(now + 60_000)).toEqual({ emailed: 0, resolved: 0 });
    expect(deliverToAll).not.toHaveBeenCalled();
    await deliverToPerson("user-1", { subject: "New failure", text: "New failure" }, { source: "checkins", project: job.project, jobId: job.id, kind: "job_failed", class: "needs_you" });
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("sends the 15-minute pager escalation with its job ID and records consumption", async () => {
    expect(await escalatePages(now)).toBe(1);
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(events.some((e) => e.name === "pager.escalated")).toBe(true);
    expect(await escalatePages(now + 60_000)).toBe(0);
    expect(deliverToAll).not.toHaveBeenCalled();
  });
});
