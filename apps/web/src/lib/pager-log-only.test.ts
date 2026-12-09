import { beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { deliverToAll } from "@/lib/alerts/channels";
import { appendAudit } from "@/lib/audit";
import { escalatePages } from "./pager";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("@/lib/alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));

const NOW = Date.parse("2026-12-03T12:00:00Z");
let jobs: unknown[] = [];
let inserts: unknown[] = [];
const pagedEvent = { name: "pager.paged", userId: "user-1", createdAt: new Date(NOW - 20 * 60_000), properties: { jobId: "job-1", project: "owner/repo", alertKey: "k1", at: new Date(NOW - 20 * 60_000).toISOString() } };
const db = {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    if (table === schema.events) return [pagedEvent];
    if (table === schema.checkinJobs) return jobs;
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  insert: () => ({ values: (v: unknown) => { inserts.push(v); return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-2" }] }) }; } }),
  // The conditional insert: a row only if the job still exists and is not log_only.
  execute: async () => {
    const live = (jobs as { alertMode: string | null }[])[0] ?? null;
    const writes = live !== null && live.alertMode !== "log_only";
    if (writes) inserts.push({ key: "pager_escalated" });
    return { rows: [{ id: writes ? "alert-2" : null, found: live !== null, alert_mode: live?.alertMode ?? null }] };
  },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  inserts = [];
  vi.clearAllMocks();
  vi.stubEnv("SPOOKY_PAGER_GITHUB", "on");
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(appendAudit).mockResolvedValue(undefined as never);
});

it("creates no escalation alert for a log_only job", async () => {
  jobs = [{ id: "job-1", userId: "user-1", name: "New check", project: "owner/repo", status: "down", lastNote: null, alertMode: "log_only" }];
  expect(await escalatePages(NOW)).toBe(0);
  expect(inserts).toEqual([]);
  expect(deliverToAll).not.toHaveBeenCalled();
});

it("creates no escalation alert for a missing job", async () => {
  jobs = [];
  expect(await escalatePages(NOW)).toBe(0);
  expect(inserts).toEqual([]);
});
