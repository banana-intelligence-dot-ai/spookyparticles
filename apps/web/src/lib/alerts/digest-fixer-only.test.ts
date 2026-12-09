import { describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { latestNumbers } from "@/lib/checkin-stats";
import { renderDigest, digestSentCounts } from "./digest";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));

const nowMs = Date.parse("2026-11-12T14:01:00Z");
const jobs = [
  { id: "normal-1", name: "Normal", project: "normal-app", status: "up", lastPingAt: new Date(nowMs).toISOString(), alertMode: "normal" },
  { id: "fixer-1", name: "Private", project: "fixer-app", status: "down", lastPingAt: null, alertMode: "fixer_only" },
] as const;

// The alert rows retain their ordinary kinds. Only their job IDs decide digest visibility.
const recent = [
  { kind: "job_failed", payload: { jobId: "normal-1" }, createdAt: new Date(nowMs) },
  { kind: "job_failed", payload: { jobId: "fixer-1" }, createdAt: new Date(nowMs) },
  { kind: "job_value", payload: { jobId: "fixer-1" }, createdAt: new Date(nowMs) },
];

describe("fixer only daily digest", () => {
  it("excludes a fixer alert after its job is deleted", () => {
    expect(digestSentCounts([{ kind: "job_failed", payload: { jobId: "fixer-1" }, createdAt: new Date(nowMs) }], [jobs[0]], [
      { target: "checkin:fixer-1", action: "checkin.created", createdAt: new Date(nowMs - 60_000), before: null, after: { alertMode: "fixer_only" } },
    ])).toEqual({});
  });

  it("excludes a fixer pager escalation before a switch, and counts a new alert after", () => {
    const switched = [{ ...jobs[1], alertMode: "normal" as const }];
    expect(digestSentCounts([
      { kind: "job_failed", payload: { jobId: "fixer-1" }, createdAt: new Date(nowMs - 30_000) },
      { kind: "job_failed", payload: { jobId: "fixer-1" }, createdAt: new Date(nowMs + 30_000) },
    ], switched, [
      { target: "checkin:fixer-1", action: "checkin.created", createdAt: new Date(nowMs - 60_000), before: null, after: { alertMode: "fixer_only" } },
      { target: "checkin:fixer-1", action: "checkin.updated", createdAt: new Date(nowMs), before: { alertMode: "fixer_only" }, after: { alertMode: "normal" } },
    ])).toEqual({ job_failed: 1 });
  });

  it("counts a normal job that never switched", () => {
    expect(digestSentCounts([recent[0]], [jobs[0]], [])).toEqual({ job_failed: 1 });
  });

  it("excludes a fixer job's stored number even when a normal job shares its project", async () => {
    const rows = [
      { job: { id: "normal-1", name: "Normal", project: "shared-app", status: "up" }, stat: { day: "2026-11-11", mainName: "runs", mainValue: 2, mainWeek: null, counts: {} } },
      { job: { id: "fixer-1", name: "Private", project: "shared-app", status: "down" }, stat: { day: "2026-11-11", mainName: "secrets", mainValue: 900, mainWeek: null, counts: {} } },
    ];
    vi.mocked(getDb).mockReturnValue({ select: () => ({ from: (table: unknown) => ({ leftJoin: () => ({ where: async (predicate: SQL) => {
      const q = new PgDialect().sqlToQuery(predicate);
      return table === schema.checkinJobs && q.params.includes("user-1") ? rows : [];
    } }) }) }) } as never);
    expect(await latestNumbers("user-1", new Set(["fixer-1"]))).toEqual({ apps: [expect.objectContaining({ mainName: "runs", mainValue: 2 })], uncounted: [] });
  });

  it("omits fixer jobs from job counts, lists, alert counts and latest numbers", () => {
    const sent = digestSentCounts(recent, jobs);
    expect(sent).toEqual({ job_failed: 1 });
    const notice = renderDigest({
      jobs: [...jobs], sent, nowMs,
      todayUrl: "https://spooky.example/app/jobs", optOutUrl: "https://spooky.example/opt-out",
      numbers: { apps: [
        { app: "normal-app", day: "2026-11-11", mainName: "runs", mainValue: 2, week: null, counts: {} },
        { app: "fixer-app", day: "2026-11-11", mainName: "secrets", mainValue: 900, week: null, counts: {} },
      ], uncounted: ["fixer-app"] },
    })!;
    expect(notice.subject).toBe("Spooky daily: all 1 job fine");
    expect(notice.text).toContain("normal-app 2 runs");
    expect(notice.text).toContain("Last 24 h: 1 failed runs.");
    expect(notice.text).not.toContain("Private");
    expect(notice.text).not.toContain("fixer-app");
    expect(notice.text).not.toContain("900");
  });
});
