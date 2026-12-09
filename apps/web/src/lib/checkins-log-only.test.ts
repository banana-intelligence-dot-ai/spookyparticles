import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { deliverToAll } from "./alerts/channels";
import { pageGithub, pagerEnabled } from "./pager";
import { notifyJob } from "./checkins";
import { appendAudit } from "@/lib/audit";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));
vi.mock("./claims", () => ({ claimsFor: vi.fn().mockResolvedValue([]), claimFor: vi.fn().mockReturnValue(null) }));
vi.mock("./agent-first", () => ({ shouldDeferToAgent: vi.fn().mockResolvedValue(false) }));

const job = { id: "job-1", userId: "user-1", name: "New check", project: "owner/repo", missCount: 1 };
const notice = { subject: "New check: quiet", text: "New check is down", priority: "high" as const, key: "job_quiet:job-1:1" };
let stored: { alertMode: string | null } | null = null;
let inserts: unknown[] = [];
const db = {
  select: () => ({ from: (table: unknown) => ({ where: () => {
    if (table === schema.checkinJobs) return { limit: async () => (stored ? [stored] : []) };
    if (table === schema.alertChannels) return [{ id: "channel-1", kind: "github", project: "owner/repo", enabled: true }];
    return { limit: async () => [{ email: "person@example.com" }] };
  } }) }),
  insert: () => ({ values: (v: unknown) => { inserts.push(v); return { onConflictDoNothing: () => ({ returning: async () => [{ id: "alert-1" }] }) }; } }),
  // The conditional insert: a row only if the job still exists and is not log_only.
  execute: async () => {
    const writes = stored !== null && stored.alertMode !== "log_only";
    if (writes) inserts.push({ key: notice.key });
    return { rows: [{ id: writes ? "alert-1" : null, found: stored !== null, alert_mode: stored?.alertMode ?? null }] };
  },
  update: () => ({ set: () => ({ where: async () => undefined }) }),
};

beforeEach(() => {
  stored = null;
  inserts = [];
  vi.clearAllMocks();
  vi.stubEnv("SP_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(pagerEnabled).mockReturnValue(true);
  vi.mocked(pageGithub).mockResolvedValue({ ok: true });
  vi.mocked(deliverToAll).mockResolvedValue([{ kind: "email", label: "account email", ok: true }]);
});

describe("log_only jobs", () => {
  it.each(["job_quiet", "job_failed", "job_recovered"] as const)("%s writes no alert, calls no sender, and one audit line", async (kind) => {
    stored = { alertMode: "log_only" };
    await notifyJob({ ...job, alertMode: "log_only" } as never, kind, notice);
    expect(inserts).toEqual([]);
    expect(pageGithub).not.toHaveBeenCalled();
    expect(deliverToAll).not.toHaveBeenCalled();
    const logged = vi.mocked(appendAudit).mock.calls.filter(([a]) => a.action === "alert.logged_only");
    expect(logged).toHaveLength(1);
    expect(logged[0][0]).toMatchObject({ userId: "user-1", after: { jobId: "job-1", kind } });
  });

  it("creates and sends nothing when the job row is gone before notifyJob runs", async () => {
    stored = null;
    await notifyJob({ ...job, alertMode: null } as never, "job_quiet", notice);
    expect(inserts).toEqual([]);
    expect(pageGithub).not.toHaveBeenCalled();
    expect(deliverToAll).not.toHaveBeenCalled();
  });

  it("still alerts a normal job", async () => {
    stored = { alertMode: null };
    await notifyJob({ ...job, alertMode: null } as never, "job_quiet", notice);
    expect(inserts).toHaveLength(1);
  });
});
