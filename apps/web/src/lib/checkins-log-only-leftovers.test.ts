import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { notifyJob } from "./checkins";
import { toolsFor } from "./mcp/tools";
import { appendAudit } from "@/lib/audit";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/person", () => ({ deliverToPerson: vi.fn() }));
vi.mock("./mutes", async (original) => ({ ...await original<typeof import("./mutes")>(), alertMuted: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));
vi.mock("./agent-first", () => ({ shouldDeferToAgent: vi.fn().mockResolvedValue(false) }));

const dialect = new PgDialect();
const job = { id: "job-1", userId: "user-1", name: "Nightly", project: "owner/repo", missCount: 0, alertMode: "log_only" };
const failed = { subject: "Nightly: run failed", text: "Nightly failed", priority: "high" as const, key: "job_failed:job-1:2026-12-04", firstEpisode: true };

/** The audit log as stored: what appendAudit wrote. */
let audit: { userId: string | null; action: string; target: string; after: Record<string, unknown> | null }[];
let alertRows: unknown[];

const db = {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    if (table === schema.checkinJobs) return { limit: async () => [{ alertMode: "log_only" }] };
    if (table === schema.auditLog) {
      const rows = audit.map((a) => ({ action: a.action, target: a.target, userId: a.userId, key: (a.after?.key as string | undefined) ?? null }));
      return Object.assign(Promise.resolve(rows), { limit: async () => rows });
    }
    if (table === schema.alertChannels) return Promise.resolve([]);
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  insert: () => ({ values: (v: unknown) => { alertRows.push(v); return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-1" }] }) }; } }),
  // The job is log_only: the claim statement writes no alert row and reports the mode.
  execute: async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    if (!/insert into "alerts"/i.test(q.sql)) throw new Error(`unexpected statement: ${q.sql}`);
    return { rows: [{ id: null, found: true, alert_mode: "log_only" }] };
  },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  audit = [];
  alertRows = [];
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.mocked(pagerEnabled).mockReturnValue(true);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(appendAudit).mockImplementation(async (e) => { audit.push({ userId: e.userId ?? null, action: e.action, target: e.target, after: (e.after ?? null) as Record<string, unknown> | null }); });
});

const loggedOnly = () => audit.filter((a) => a.action === "alert.logged_only");

describe("leftovers part 4a: one alert.logged_only line per alert key", () => {
  it("three failed pings with the same key on a log_only job write one alert.logged_only line and no alerts row", async () => {
    for (let i = 0; i < 3; i++) await notifyJob(job as never, "job_failed", failed);
    expect(loggedOnly()).toHaveLength(1);
    expect(loggedOnly()[0]).toMatchObject({ userId: "user-1", target: "checkin:job-1", after: { jobId: "job-1", kind: "job_failed", key: failed.key } });
    expect(alertRows).toEqual([]);
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(pageGithub).not.toHaveBeenCalled();
  });

  it("a new key gets its own line", async () => {
    await notifyJob(job as never, "job_failed", failed);
    await notifyJob(job as never, "job_failed", { ...failed, key: "job_failed:job-1:2026-12-05" });
    expect(loggedOnly().map((a) => a.after?.key)).toEqual([failed.key, "job_failed:job-1:2026-12-05"]);
  });

  it("the muted path writes the key too, once", async () => {
    vi.mocked(alertMuted).mockResolvedValue(true);
    for (let i = 0; i < 2; i++) await notifyJob(job as never, "job_failed", failed);
    expect(loggedOnly()).toHaveLength(1);
    expect(loggedOnly()[0].after).toMatchObject({ key: failed.key });
  });
});

describe("leftovers part 4b: MCP alertMode error text", () => {
  it("create_job and update_job both say normal, fixer_only or log_only for an invalid alertMode", () => {
    const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["write"] } as Actor;
    const tools = toolsFor(actor) as Record<string, { validate?: (input: Record<string, unknown>) => string | null }>;
    expect(tools.create_job.validate?.({ name: "New check", alertMode: "loud" })).toBe("alertMode: normal, fixer_only or log_only");
    expect(tools.update_job.validate?.({ job_id: "00000000-0000-4000-8000-000000000000", alertMode: "loud" })).toBe("alertMode: normal, fixer_only or log_only");
  });
});
