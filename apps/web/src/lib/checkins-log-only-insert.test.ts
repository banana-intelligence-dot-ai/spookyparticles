import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { deliverToPerson } from "./alerts/person";
import { pageGithub, pagerEnabled } from "./pager";
import { alertMuted } from "./mutes";
import { notifyJob } from "./checkins";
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
const job = { id: "job-1", userId: "user-1", name: "Nightly", project: "owner/repo", missCount: 1, alertMode: null };
const notice = { subject: "Nightly: quiet", text: "Nightly is down", priority: "high" as const, key: "job_quiet:job-1:1" };

/** The job row as the sweep judged it (what an early read sees). */
let judged: { alertMode: string | null } | null;
/** The job row at the moment the alert row is written. */
let atInsert: { alertMode: string | null } | null;
let alertRows: unknown[];
let statements: { sql: string; params: unknown[] }[];

const db = {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    if (table === schema.checkinJobs) return { limit: async () => (judged ? [judged] : []) };
    if (table === schema.alertChannels) return Promise.resolve([{ id: "channel-1", kind: "github", project: "owner/repo", enabled: true }]);
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  // A plain insert writes the row whatever the job looks like now.
  insert: () => ({ values: (v: unknown) => { alertRows.push(v); return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-1" }] }) }; } }),
  // The conditional insert: a row only if the job still exists and is not log_only.
  execute: async (query: SQL) => {
    const q = dialect.sqlToQuery(query);
    statements.push(q);
    if (!/insert into "alerts"/i.test(q.sql)) throw new Error(`unexpected statement: ${q.sql}`);
    const writes = atInsert !== null && atInsert.alertMode !== "log_only" && q.params.includes(job.id) && q.params.includes(job.userId);
    if (writes) alertRows.push({ key: notice.key });
    return { rows: [{ id: writes ? "alert-1" : null, alert_mode: atInsert?.alertMode ?? null, found: atInsert !== null }] };
  },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  judged = { alertMode: null };
  atInsert = { alertMode: null };
  alertRows = [];
  statements = [];
  vi.clearAllMocks();
  vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(alertMuted).mockResolvedValue(false);
  vi.mocked(pagerEnabled).mockReturnValue(true);
  vi.mocked(pageGithub).mockResolvedValue({ ok: false, reason: "test" });
  vi.mocked(deliverToPerson).mockResolvedValue([{ kind: "email", label: "account email", ok: true }] as never);
});

const loggedOnly = () => vi.mocked(appendAudit).mock.calls.filter(([a]) => a.action === "alert.logged_only");

describe("notifyJob: one conditional insert decides", () => {
  it("job deleted before the insert: zero alert rows and no dispatch", async () => {
    atInsert = null;
    await notifyJob(job as never, "job_quiet", notice);
    expect(alertRows).toEqual([]);
    expect(pageGithub).not.toHaveBeenCalled();
    expect(deliverToPerson).not.toHaveBeenCalled();
  });

  it("job switched to log_only before the insert: zero alert rows and no dispatch", async () => {
    atInsert = { alertMode: "log_only" };
    await notifyJob(job as never, "job_failed", { ...notice, key: "job_failed:job-1", firstEpisode: true });
    expect(alertRows).toEqual([]);
    expect(pageGithub).not.toHaveBeenCalled();
    expect(deliverToPerson).not.toHaveBeenCalled();
    expect(loggedOnly()).toHaveLength(1);
  });

  it("the insert names the job and refuses log_only in the same statement", async () => {
    await notifyJob(job as never, "job_quiet", notice);
    expect(statements).toHaveLength(1);
    const { sql, params } = statements[0];
    expect(sql).toMatch(/insert into "alerts"/i);
    expect(sql).toMatch(/from "checkin_jobs"/i);
    expect(sql).toMatch(/is distinct from 'log_only'/i);
    expect(params).toEqual(expect.arrayContaining(["job-1", "user-1", notice.key]));
    expect(deliverToPerson).toHaveBeenCalledTimes(1);
  });
});

describe("notifyJob: muted log_only failure", () => {
  it("writes exactly one alert.logged_only audit line and nothing else", async () => {
    vi.mocked(alertMuted).mockResolvedValue(true);
    judged = { alertMode: "log_only" };
    atInsert = { alertMode: "log_only" };
    await notifyJob({ ...job, alertMode: "log_only" } as never, "job_failed", notice);
    expect(loggedOnly()).toHaveLength(1);
    expect(loggedOnly()[0][0]).toMatchObject({ userId: "user-1", after: { jobId: "job-1", kind: "job_failed" } });
    expect(alertRows).toEqual([]);
    expect(deliverToPerson).not.toHaveBeenCalled();
  });
});
