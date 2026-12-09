import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { notifyJob, sweepQuietJobs } from "./checkins";
import { appendAudit } from "@/lib/audit";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./mutes", () => ({ alertMuted: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));
vi.mock("./agent-first", () => ({ shouldDeferToAgent: vi.fn().mockResolvedValue(false) }));

const dialect = new PgDialect();
const job = { id: "job-1", userId: "user-1", name: "Every 15", project: "owner/repo", missCount: 1, alertMode: null as string | null };
const notice = { subject: "Every 15: quiet", text: "Every 15 is down", priority: "high" as const, key: "job_quiet:job-1:1" };

/** The job row as stored now, read by owner-scoped selects. Null when deleted. */
let stored: { alertMode: string | null } | null;
/** What the sweep picks up. */
let candidates: Record<string, unknown>[];
let jobReads: { sql: string; params: unknown[] }[];
let alertRows: unknown[];
let jobUpdates: Record<string, unknown>[];

const db = {
  select: () => ({ from: (table: unknown) => ({ where: (cond: SQL) => {
    if (table === schema.checkinJobs) {
      jobReads.push(dialect.sqlToQuery(cond));
      const all = Promise.resolve(candidates);
      return Object.assign(all, { limit: async () => (stored ? [stored] : []) });
    }
    if (table === schema.alertChannels) return Promise.resolve([]);
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  insert: () => ({ values: (v: unknown) => { alertRows.push(v); return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-1" }] }) }; } }),
  execute: async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    if (!/insert into "alerts"/i.test(q.sql)) throw new Error(`unexpected statement: ${q.sql}`);
    const writes = stored !== null && stored.alertMode !== "log_only";
    if (writes) alertRows.push({ key: "inserted" });
    return { rows: [{ id: writes ? "alert-1" : null, found: stored !== null, alert_mode: stored?.alertMode ?? null }] };
  },
  update: (table: unknown) => ({ set: (v: Record<string, unknown>) => ({ where: async () => { if (table === schema.checkinJobs) jobUpdates.push(v); } }) }),
};

beforeEach(() => {
  stored = { alertMode: null };
  candidates = [];
  jobReads = [];
  alertRows = [];
  jobUpdates = [];
  vi.clearAllMocks();
  vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.mocked(pagerEnabled).mockReturnValue(true);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

const loggedOnly = () => vi.mocked(appendAudit).mock.calls.filter(([a]) => a.action === "alert.logged_only");

describe("muted path reads the current job row", () => {
  it("in-memory normal, stored log_only, project muted: one alert.logged_only line from an owner-scoped read", async () => {
    vi.mocked(alertMuted).mockResolvedValue(true);
    stored = { alertMode: "log_only" };
    await notifyJob({ ...job, alertMode: null } as never, "job_quiet", notice);
    expect(loggedOnly()).toHaveLength(1);
    expect(loggedOnly()[0][0]).toMatchObject({ userId: "user-1", after: { jobId: "job-1", kind: "job_quiet" } });
    expect(jobReads).toHaveLength(1);
    expect(jobReads[0].params).toEqual(expect.arrayContaining(["job-1", "user-1"]));
    expect(alertRows).toEqual([]);
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(pageGithub).not.toHaveBeenCalled();
  });

  it("in-memory log_only, row deleted, project muted: no audit line and no alert row", async () => {
    vi.mocked(alertMuted).mockResolvedValue(true);
    stored = null;
    await notifyJob({ ...job, alertMode: "log_only" } as never, "job_failed", notice);
    expect(loggedOnly()).toHaveLength(0);
    expect(alertRows).toEqual([]);
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(pageGithub).not.toHaveBeenCalled();
  });
});

describe("log_only repeat misses follow shouldRealert", () => {
  const nowMs = Date.parse("2026-12-04T12:00:00Z");
  const sweepJob = (missCount: number) => ({
    id: "job-1", userId: "user-1", name: "Every 15", project: "owner/repo", status: missCount ? "down" : "up", source: "manual", schedule: null, timeZone: null,
    periodMinutes: 15, graceMinutes: 5, maxRunMinutes: null, missCount, lastPingKind: "ok", lastPingAt: new Date(nowMs - 60 * 60_000),
    nextDueAt: new Date(nowMs - 10 * 60_000), alertMode: "log_only", owner: null,
  });

  it("miss 2 of a 15-minute job (not a realert point): status and missCount update, no alert row, no audit line", async () => {
    stored = { alertMode: "log_only" };
    candidates = [sweepJob(1)];
    expect(await sweepQuietJobs(nowMs, ["job-1"])).toEqual({ late: 0, down: 1 });
    expect(jobUpdates).toEqual([expect.objectContaining({ status: "down", missCount: 2 })]);
    expect(alertRows).toEqual([]);
    expect(loggedOnly()).toHaveLength(0);
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(pageGithub).not.toHaveBeenCalled();
  });

  it("miss 1 of the same job writes exactly one audit line and no alert row", async () => {
    stored = { alertMode: "log_only" };
    candidates = [sweepJob(0)];
    expect(await sweepQuietJobs(nowMs, ["job-1"])).toEqual({ late: 0, down: 1 });
    expect(jobUpdates).toEqual([expect.objectContaining({ status: "down", missCount: 1 })]);
    expect(alertRows).toEqual([]);
    expect(loggedOnly()).toHaveLength(1);
    expect(loggedOnly()[0][0]).toMatchObject({ userId: "user-1", after: { jobId: "job-1", kind: "job_quiet" } });
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(pageGithub).not.toHaveBeenCalled();
  });
});
