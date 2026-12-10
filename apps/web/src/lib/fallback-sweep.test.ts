/** B21b v2: the daily sweep of saved fallbacks. GitHub and the alert path are mocks; the database is a small fake. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { notifyJob } from "./checkins";
import { readWorkflowState, type WorkflowState } from "./github-dispatch";
import { deadFallbackKey, SWEEP_CONCURRENCY, SWEEP_MAX_PER_ACCOUNT_DAY, sweepFallbackWorkflows } from "./fallback-check";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./checkins", () => ({ notifyJob: vi.fn() }));
vi.mock("./github-dispatch", () => ({ readWorkflowState: vi.fn() }));
vi.mock("./fallback", () => ({ userGithubToken: vi.fn(), timeLimit: <T,>(work: Promise<T>) => work }));

const DAY = 24 * 60 * 60_000;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const fb = { repo: "acme/jobs", workflow: "backup.yml", ref: "main" };
let markers: Set<string>;
let jobRows: Record<string, unknown>[];
const db = {
  insert: () => ({ values: (v: { name: string }) => ({ onConflictDoNothing: async () => { markers.add(v.name); } }) }),
  select: (cols?: Record<string, unknown>) => ({ from: () => ({ where: async () => (cols && "name" in cols ? [...markers].filter((m) => m.endsWith(NOW_DAY())).map((name) => ({ name })) : jobRows) }) }),
};
let dayOf = "2026-12-10";
const NOW_DAY = () => dayOf;
const job = (i: number, userId = "user-1") => ({ id: `job-${i}`, userId, name: `Job ${i}`, fallback: fb, status: "up" });
const state = (s: WorkflowState) => vi.mocked(readWorkflowState).mockResolvedValue(s);

beforeEach(() => {
  markers = new Set();
  dayOf = "2026-12-10";
  jobRows = [job(1)];
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
});

describe("B21b v2: daily sweep of saved fallbacks", () => {
  it("a disabled workflow raises exactly one incident for the job, keyed by job and day, through notifyJob", async () => {
    state({ kind: "inactive", state: "disabled_manually" });
    expect(await sweepFallbackWorkflows(NOW)).toMatchObject({ checked: 1, raised: 1 });
    expect(notifyJob).toHaveBeenCalledTimes(1);
    const [j, kind, n] = vi.mocked(notifyJob).mock.calls[0];
    expect(j.id).toBe("job-1");
    expect(kind).toBe("job_failed");
    expect(n.subject).toBe("Job 1: fallback workflow backup.yml is not active (disabled_manually)");
    expect(n.key).toBe("fallback_dead:job-1:2026-12-10");
    expect(n.key).toBe(deadFallbackKey("job-1", NOW));
    expect(n.firstEpisode).toBe(false);
  });
  it("a missing workflow raises one incident", async () => {
    state({ kind: "not_found" });
    await sweepFallbackWorkflows(NOW);
    expect(vi.mocked(notifyJob).mock.calls[0][2].subject).toBe("Job 1: fallback workflow backup.yml is missing");
  });
  it("a repo the App can't see says so, and never says the workflow is missing", async () => {
    state({ kind: "not_installed" });
    await sweepFallbackWorkflows(NOW);
    const n = vi.mocked(notifyJob).mock.calls[0][2];
    expect(n.subject).toBe("Job 1: Spooky's GitHub App can't see acme/jobs");
    expect(`${n.subject} ${n.text}`).not.toMatch(/missing|not found/i);
  });
  it("an active workflow raises none", async () => {
    state({ kind: "active" });
    expect(await sweepFallbackWorkflows(NOW)).toMatchObject({ checked: 1, raised: 0 });
    expect(notifyJob).not.toHaveBeenCalled();
  });
  it("a job is checked once a day: a later run that day skips it and raises nothing more; the next day checks again", async () => {
    state({ kind: "inactive", state: "disabled_inactivity" });
    await sweepFallbackWorkflows(NOW);
    expect(await sweepFallbackWorkflows(NOW + 60 * 60_000)).toMatchObject({ checked: 0, raised: 0 });
    expect(readWorkflowState).toHaveBeenCalledTimes(1);
    expect(notifyJob).toHaveBeenCalledTimes(1);
    dayOf = "2026-12-11";
    await sweepFallbackWorkflows(NOW + DAY);
    expect(notifyJob).toHaveBeenCalledTimes(2);
    expect(vi.mocked(notifyJob).mock.calls[1][2].key).toBe("fallback_dead:job-1:2026-12-11");
  });
  it("an unreadable answer is not marked, so the next run tries the job again", async () => {
    state({ kind: "error" });
    expect(await sweepFallbackWorkflows(NOW)).toMatchObject({ checked: 0, raised: 0 });
    state({ kind: "active" });
    expect(await sweepFallbackWorkflows(NOW + 60_000)).toMatchObject({ checked: 1 });
  });
  it("hands the job's own row to notifyJob, so its alertMode and pause apply", async () => {
    jobRows = [{ ...job(2), alertMode: "log_only", pausedUntil: new Date(NOW + DAY) }];
    state({ kind: "not_found" });
    await sweepFallbackWorkflows(NOW);
    expect(vi.mocked(notifyJob).mock.calls[0][0]).toMatchObject({ id: "job-2", alertMode: "log_only" });
  });
});

describe("B21b v2: the sweep stays inside its budget", () => {
  const slow = (ms: number) => {
    let running = 0;
    const peak = { value: 0 };
    vi.mocked(readWorkflowState).mockImplementation(async () => {
      running += 1;
      peak.value = Math.max(peak.value, running);
      await new Promise((r) => setTimeout(r, ms));
      running -= 1;
      return { kind: "active" };
    });
    return peak;
  };
  it("100 slow fallbacks across accounts stop at the budget, four at a time, and the rest are left for the next run", async () => {
    jobRows = Array.from({ length: 100 }, (_, i) => job(i, `user-${i}`));
    const peak = slow(20);
    const started = Date.now();
    const first = await sweepFallbackWorkflows(NOW, { budgetMs: 100 });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(peak.value).toBe(SWEEP_CONCURRENCY);
    expect(first.checked).toBeGreaterThan(0);
    expect(first.checked).toBeLessThan(100);
    expect(first.left).toBe(100 - first.checked);
    // The next runs that day pick up exactly the unchecked jobs, never a checked one again.
    let total = first.checked;
    for (let run = 0; run < 30 && total < 100; run += 1) total += (await sweepFallbackWorkflows(NOW, { budgetMs: 100 })).checked;
    expect(total).toBe(100);
    expect(vi.mocked(readWorkflowState)).toHaveBeenCalledTimes(100);
  });
  it("no more than 25 checks per account per day", async () => {
    jobRows = Array.from({ length: 30 }, (_, i) => job(i));
    state({ kind: "active" });
    expect(await sweepFallbackWorkflows(NOW)).toMatchObject({ checked: SWEEP_MAX_PER_ACCOUNT_DAY });
    expect(await sweepFallbackWorkflows(NOW + 60_000)).toMatchObject({ checked: 0 });
  });
  it("each GitHub call gets a timeout of 5 s or less", async () => {
    jobRows = [job(1), job(2)];
    vi.mocked(readWorkflowState).mockImplementation(async (_u, _r, _w, ms) => {
      expect(ms).toBeLessThanOrEqual(5_000);
      return { kind: "active" };
    });
    expect(await sweepFallbackWorkflows(NOW)).toMatchObject({ checked: 2 });
  });
});
