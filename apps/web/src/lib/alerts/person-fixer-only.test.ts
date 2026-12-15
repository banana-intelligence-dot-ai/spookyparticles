import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { appendAudit } from "@/lib/audit";
import { deliverToAll } from "./channels";
import { deliverToPerson } from "./person";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./channels", () => ({ deliverToAll: vi.fn() }));

const dialect = new PgDialect();
let mode: "normal" | "fixer_only" = "fixer_only";
let jobExists = true;
let lookupError: Error | null = null;
const db = {
  select: () => ({ from: (table: unknown) => ({ where: (predicate: SQL) => ({ limit: async () => {
    if (lookupError) throw lookupError;
    const query = dialect.sqlToQuery(predicate);
    const id = query.params.includes("job-1") ? "job-1" : query.params.includes("other-job") ? "other-job" : null;
    const owner = id === "job-1" ? "user-1" : id === "other-job" ? "user-2" : null;
    if (table !== schema.checkinJobs || !query.sql.includes('"checkin_jobs"."id"') || !query.sql.includes('"checkin_jobs"."user_id"') || !owner || !query.params.includes(owner) || (id === "job-1" && !jobExists)) return [];
    return [{ alertMode: mode }];
  } }) }) }),
};
const notice = { subject: "Failed", text: "private failure detail", priority: "high" as const };

beforeEach(() => {
  vi.clearAllMocks();
  mode = "fixer_only";
  jobExists = true;
  lookupError = null;
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(deliverToAll).mockResolvedValue([{ kind: "email", label: "account email", ok: true }]);
});

describe("fixer only person boundary", () => {
  it("suppresses a job alert and audits only safe metadata", async () => {
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: "owner/repo", jobId: "job-1", kind: "job_failed", class: "needs_you" })).toEqual([]);
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(appendAudit).toHaveBeenCalledTimes(1);
    expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "alert.person_suppressed", after: expect.objectContaining({ jobId: "job-1", source: "checkins", kind: "job_failed" }) }));
    expect(JSON.stringify(vi.mocked(appendAudit).mock.calls)).not.toContain(notice.text);
  });

  it("applies a switch only to new deliveries", async () => {
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: null, jobId: "job-1", class: "needs_you" })).toEqual([]);
    mode = "normal";
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: null, jobId: "job-1", class: "needs_you" })).toEqual([{ kind: "email", label: "account email", ok: true }]);
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("keeps unrelated deliveries unchanged", async () => {
    await deliverToPerson("user-1", notice, { source: "daily_digest", project: null, class: "needs_you" });
    expect(deliverToAll).toHaveBeenCalledTimes(1);
  });

  it("suppresses delivery for a deleted job", async () => {
    jobExists = false;
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: null, jobId: "job-1", kind: "job_failed", class: "needs_you" })).toEqual([]);
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "alert.person_suppressed", after: expect.objectContaining({ reason: "job_missing", jobId: "job-1" }) }));
  });

  it("suppresses delivery for another user's job id", async () => {
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: null, jobId: "other-job", class: "needs_you" })).toEqual([]);
    expect(deliverToAll).not.toHaveBeenCalled();
    expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "alert.person_suppressed", after: expect.objectContaining({ reason: "job_missing", jobId: "other-job" }) }));
  });

  it("delivers once after a failed job lookup even if its audit fails", async () => {
    lookupError = new Error("db unavailable");
    vi.mocked(appendAudit).mockRejectedValue(new Error("audit unavailable"));
    expect(await deliverToPerson("user-1", notice, { source: "checkins", project: null, jobId: "job-1", class: "needs_you" })).toEqual([{ kind: "email", label: "account email", ok: true }]);
    expect(deliverToAll).toHaveBeenCalledTimes(1);
    expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "alert.mode_lookup_failed", after: expect.objectContaining({ jobId: "job-1" }) }));
  });
});
