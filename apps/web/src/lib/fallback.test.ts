/** B21: a check-in's fallback GitHub workflow. GitHub is a fixture (stubbed fetch); the database is a fake that enforces the unique (job, window) key. */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import { appendAudit } from "./audit";
import { locateRepo } from "./github-refresh";
import { CAP_PER_ACCOUNT_HOUR, cleanFallback, effectiveJobCap, LINE_NO_PERMISSION, LINE_SKIPPED, LINK_GITHUB, startFallback, sweepFallbackResults, validRef, type StoredFallback } from "./fallback";
import { FALLBACK_CHECK_MODE, fallbackBlockMessage, runFallbackCheck } from "./fallback-check";
import { dispatch422Reason } from "./github-dispatch";
import { createJobFromBody } from "./checkin-create";
import { updateJobFromBody } from "./checkin-update";
import { createJob, updateJob } from "./checkins";
import type { Actor } from "./actor";
import { toolsFor } from "./mcp/tools";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", () => ({ appendAudit: vi.fn() }));
vi.mock("./github-refresh", () => ({ locateRepo: vi.fn() }));
vi.mock("./connections", () => ({ getInstallationToken: vi.fn().mockResolvedValue("ghs_secret_installation_token") }));
const userToken = vi.hoisted(() => ({ value: "gho_user_token" as string | null }));
vi.mock("./auth", () => ({ getAuth: () => ({ api: { getAccessToken: async () => (userToken.value ? { accessToken: userToken.value } : null) } }) }));
vi.mock("./checkins", async (original) => ({ ...await original<typeof import("./checkins")>(), createJob: vi.fn(), updateJob: vi.fn() }));

const dialect = new PgDialect();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WINDOW = Date.parse("2026-12-10T03:00:00Z");
const fb: StoredFallback = { repo: "acme/jobs", workflow: "backup.yml", ref: "main", configuredBy: "api_key:k1" };
const job = { id: "job-1", userId: "user-1", fallback: fb };
const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["write"] } as Actor;

type Row = { id: string; userId: string; jobId: string; windowStart: Date; repo: string; workflow: string; ref: string; status: string; line: string | null; startedAt: Date | null; checkedAt: Date | null; runId: string | null; createdAt: Date };
let rows: Row[];
let accounts: { id: string }[];
let incidents: unknown[];
let clock: number;
let lastJobId: string;
let calls: { method: string; url: string; body?: string; auth?: string }[];
let dispatchStatus: number;
let throwOnFetch: boolean;
let hang: boolean;
let runList: { id: number; status: string; conclusion: string | null; created_at: string }[];
let pushAllowed: boolean;
let wfState: { status: number; state?: string };
let wfFile: { status: number; text?: string } | "hang";
let dispatchBody: string | null;
let installationSeesRepo: boolean;

const rowIdIn = (params: unknown[]) => rows.find((r) => params.includes(r.id));
const db = {
  insert: () => ({ values: (v: Omit<Row, "id" | "status" | "line" | "startedAt" | "checkedAt" | "runId">) => ({ onConflictDoNothing: () => ({ returning: async () => {
    if (rows.some((r) => r.jobId === v.jobId && r.windowStart.getTime() === v.windowStart.getTime())) return [];
    const row: Row = { ...v, id: `row-${rows.length + 1}`, status: "pending", line: null, startedAt: null, checkedAt: null, runId: null };
    rows.push(row);
    lastJobId = v.jobId;
    return [{ id: row.id }];
  } }) }) }),
  select: (cols?: Record<string, unknown>) => ({ from: (table: unknown) => ({ where: (_cond: SQL) => {
    if (table === schema.account) return { limit: async () => accounts };
    if (cols && "job" in cols) {
      const counted = rows.filter((r) => r.status !== "skipped" && r.createdAt.getTime() > clock - 24 * HOUR);
      return Promise.resolve([{ job: String(counted.filter((r) => r.jobId === lastJobId).length), account: String(counted.filter((r) => r.createdAt.getTime() > clock - HOUR).length) }]);
    }
    if (cols && "id" in cols) return { limit: async () => rows.filter((r) => r.jobId === lastJobId && r.status === "skipped" && r.createdAt.getTime() >= Math.floor(clock / DAY) * DAY).slice(0, 1).map((r) => ({ id: r.id })) };
    if (cols && "runId" in cols) return Promise.resolve(rows.filter((r) => r.runId).map((r) => ({ runId: r.runId })));
    return { orderBy: () => ({ limit: async () => rows.filter((r) => r.status === "started" && r.startedAt && r.startedAt.getTime() > clock - 24 * HOUR).sort((a, b) => a.startedAt!.getTime() - b.startedAt!.getTime()) }) };
  } }) }),
  update: (table: unknown) => ({ set: (v: Record<string, unknown>) => ({ where: (cond: SQL) => {
    if (table === schema.alerts) { incidents.push(v.payload); return Promise.resolve([]); }
    const params = dialect.sqlToQuery(cond).params;
    const one = rowIdIn(params);
    let hit: Row[];
    if (one) hit = [one];
    else if (v.status === "failed") hit = rows.filter((r) => r.status === "pending" && r.createdAt.getTime() < clock - 10 * MIN);
    else if (v.status === "unknown") hit = rows.filter((r) => r.status === "started" && r.startedAt && r.startedAt.getTime() <= clock - 24 * HOUR);
    else hit = [];
    for (const r of hit) Object.assign(r, v);
    return Object.assign(Promise.resolve(undefined), { returning: async () => hit });
  } }) }),
};

const GOOD_WORKFLOW = "on:\n  workflow_dispatch:\n    inputs:\n      spooky_fallback:\n        required: false\n        default: \"false\"\njobs: {}\n";
const NO_INPUT_WORKFLOW = "on:\n  workflow_dispatch:\njobs: {}\n";

const runJson = (r: (typeof runList)[number]) => JSON.stringify(r);

beforeEach(() => {
  rows = [];
  accounts = [{ id: "acct-1" }];
  incidents = [];
  clock = WINDOW;
  lastJobId = "job-1";
  calls = [];
  dispatchStatus = 204;
  throwOnFetch = false;
  hang = false;
  runList = [];
  pushAllowed = true;
  wfState = { status: 200, state: "active" };
  wfFile = { status: 200, text: GOOD_WORKFLOW };
  dispatchBody = null;
  installationSeesRepo = true;
  userToken.value = "gho_user_token";
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(locateRepo).mockResolvedValue({ repo: { id: "n", name: "acme/jobs" }, accountNodeId: "a", connectionId: "c1" } as never);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    if (throwOnFetch) throw new Error("GitHub down");
    calls.push({ method: init?.method ?? "GET", url: String(url), body: init?.body, auth: init?.headers?.Authorization });
    if (hang) return new Promise(() => undefined);
    if (init?.method === "POST") return new Response(dispatchBody, { status: dispatchStatus });
    if (String(url).includes("/contents/.github/workflows/")) return wfFile === "hang" ? new Promise(() => undefined) : new Response(wfFile.text === undefined ? "{}" : JSON.stringify({ type: "file", encoding: "base64", content: Buffer.from(wfFile.text).toString("base64") }), { status: wfFile.status });
    if (/\/actions\/workflows\/[^/?]+$/.test(String(url))) return new Response(JSON.stringify({ state: wfState.state }), { status: wfState.status });
    const byId = /\/actions\/runs\/(\d+)$/.exec(String(url));
    if (byId) { const r = runList.find((x) => String(x.id) === byId[1]); return r ? new Response(runJson(r), { status: 200 }) : new Response("{}", { status: 404 }); }
    if (String(url).includes("/actions/workflows/")) return new Response(JSON.stringify({ workflow_runs: runList }), { status: 200 });
    if (!installationSeesRepo && init?.headers?.Authorization?.startsWith("Bearer ghs_")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify({ permissions: { push: pushAllowed } }), { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const posts = () => calls.filter((c) => c.method === "POST");

describe("dispatch once per window", () => {
  it("1: three late evaluations of one window dispatch exactly once", async () => {
    const lines = [await startFallback(job, WINDOW, clock), await startFallback(job, WINDOW, clock), await startFallback(job, WINDOW, clock)];
    expect(lines).toEqual(["Fallback started: backup.yml on acme/jobs", null, null]);
    expect(posts()).toHaveLength(1);
  });
  it("1: the once-per-window guard is a unique index on (job, window) in the schema", () => {
    const cfg = getTableConfig(schema.checkinFallbacks);
    const unique = cfg.indexes.find((i) => i.config.name === "checkin_fallbacks_job_window_uq");
    expect(unique?.config.unique).toBe(true);
    expect(unique?.config.columns.map((c) => (c as { name: string }).name)).toEqual(["job_id", "window_start"]);
  });
  it("2: no fallback means no dispatch", async () => {
    expect(await startFallback({ ...job, fallback: null }, WINDOW)).toBeNull();
    expect(calls).toEqual([]);
    expect(rows).toHaveLength(0);
  });
  it("8: a recovery and a second miss in the same window dispatch nothing more; a new window dispatches again", async () => {
    await startFallback(job, WINDOW, clock);
    expect(await startFallback(job, WINDOW, clock)).toBeNull();
    expect(await startFallback(job, WINDOW + HOUR, clock)).toBe("Fallback started: backup.yml on acme/jobs");
    expect(posts()).toHaveLength(2);
  });
});

describe("caps", () => {
  it("a 1-minute job that stays down for 2 hours dispatches exactly 3 times, the rest are skipped with an audit row", async () => {
    const lines: (string | null)[] = [];
    for (let m = 0; m < 120; m += 1) { clock = WINDOW + m * MIN; lines.push(await startFallback(job, clock, clock)); }
    expect(posts()).toHaveLength(3);
    expect(lines.filter((l) => l === LINE_SKIPPED)).toHaveLength(117);
    expect(lines[0]).toBe("Fallback started: backup.yml on acme/jobs");
    // The incident line is said every window, but the audit log gets one entry per job per UTC day.
    expect(rows.filter((r) => r.status === "skipped" && r.line === LINE_SKIPPED)).toHaveLength(117);
    const skipped = vi.mocked(appendAudit).mock.calls.filter((c) => c[0].action === "checkin.fallback_skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0][0].after).toMatchObject({ repo: "acme/jobs", workflow: "backup.yml", result: "limit_reached" });
  });
  it("the limit-reached audit entry comes again on the next UTC day", async () => {
    for (let m = 0; m < 6; m += 1) { clock = WINDOW + m * MIN; await startFallback(job, clock, clock); }
    expect(vi.mocked(appendAudit).mock.calls.filter((c) => c[0].action === "checkin.fallback_skipped")).toHaveLength(1);
    // Next UTC day, the job's own rolling day has not cleared yet (rows from 3 hours before midnight still count).
    clock = Math.floor(WINDOW / DAY) * DAY + DAY + 30 * MIN;
    expect(await startFallback(job, clock, clock)).toBe(LINE_SKIPPED);
    expect(vi.mocked(appendAudit).mock.calls.filter((c) => c[0].action === "checkin.fallback_skipped")).toHaveLength(2);
  });
  it("the job allowance comes back after a rolling day", async () => {
    for (let m = 0; m < 5; m += 1) { clock = WINDOW + m * MIN; await startFallback(job, clock, clock); }
    expect(posts()).toHaveLength(3);
    clock = WINDOW + 25 * HOUR;
    expect(await startFallback(job, clock, clock)).toBe("Fallback started: backup.yml on acme/jobs");
    expect(posts()).toHaveLength(4);
  });
  it("an account dispatches at most 20 in an hour across its jobs", async () => {
    const results: (string | null)[] = [];
    for (let i = 0; i < CAP_PER_ACCOUNT_HOUR + 3; i += 1) results.push(await startFallback({ ...job, id: `job-${i}` }, WINDOW, clock));
    expect(posts()).toHaveLength(CAP_PER_ACCOUNT_HOUR);
    expect(results.slice(CAP_PER_ACCOUNT_HOUR)).toEqual([LINE_SKIPPED, LINE_SKIPPED, LINE_SKIPPED]);
  });
});

describe("incident lines", () => {
  it("4: no Actions write shows the grant line", async () => {
    dispatchStatus = 403;
    expect(await startFallback(job, WINDOW, clock)).toBe(LINE_NO_PERMISSION);
    expect(LINE_NO_PERMISSION).toBe("Can't start fallback: grant Actions write");
    expect(rows[0].status).toBe("no_permission");
  });
  it("a refused dispatch shows a short reason", async () => {
    dispatchStatus = 422;
    expect(await startFallback(job, WINDOW, clock)).toBe("Fallback failed to start: http 422");
  });
  it("GitHub down shows a failed line instead of throwing", async () => {
    throwOnFetch = true;
    expect(await startFallback(job, WINDOW, clock)).toBe("Fallback failed to start: GitHub request failed.");
  });
  it("a dispatch that hangs past the timeout ends the row failed, so the sweep is never held up", async () => {
    vi.useFakeTimers();
    hang = true;
    const pending = startFallback(job, WINDOW, clock);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await pending).toBe("Fallback failed to start: timed out");
    expect(rows[0].status).toBe("failed");
  });
});

describe("read-back", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const dispatchedRow = (n: number, startMs: number): Row => ({ id: `row-${n}`, userId: "user-1", jobId: "job-1", windowStart: new Date(startMs - 5 * MIN), repo: "acme/jobs", workflow: "backup.yml", ref: "main", status: "started", line: null, startedAt: new Date(startMs), checkedAt: null, runId: null, createdAt: new Date(startMs) });

  it("5: the run's result is read back and shown: success, failure, and still running", async () => {
    rows = [dispatchedRow(1, WINDOW)];
    clock = WINDOW + 10 * MIN;
    runList = [{ id: 11, status: "completed", conclusion: "success", created_at: iso(WINDOW + 2_000) }];
    expect(await sweepFallbackResults(clock)).toEqual({ checked: 1, finished: 1 });
    expect(rows[0]).toMatchObject({ status: "succeeded", line: "Fallback succeeded", runId: "11" });
    rows = [dispatchedRow(1, WINDOW)];
    runList = [{ id: 12, status: "completed", conclusion: "failure", created_at: iso(WINDOW + 2_000) }];
    await sweepFallbackResults(clock);
    expect(rows[0]).toMatchObject({ status: "run_failed", line: "Fallback failed", runId: "12" });
    rows = [dispatchedRow(1, WINDOW)];
    runList = [{ id: 13, status: "in_progress", conclusion: null, created_at: iso(WINDOW + 2_000) }];
    expect(await sweepFallbackResults(clock)).toEqual({ checked: 1, finished: 0 });
    expect(rows[0]).toMatchObject({ status: "started", runId: "13" });
    runList = [{ id: 13, status: "completed", conclusion: "success", created_at: iso(WINDOW + 2_000) }];
    await sweepFallbackResults(clock);
    expect(rows[0]).toMatchObject({ status: "succeeded", runId: "13" });
  });

  it("2 (round 2): two windows and a manual run between them: each row claims its own run, the manual run is never claimed", async () => {
    const t1 = WINDOW;
    const t2 = WINDOW + 60_000;
    rows = [dispatchedRow(1, t1), dispatchedRow(2, t2)];
    clock = WINDOW + 10 * MIN;
    runList = [
      { id: 101, status: "completed", conclusion: "success", created_at: iso(t1 + 2_000) },
      { id: 555, status: "completed", conclusion: "failure", created_at: iso(t1 + 30_000) },
      { id: 102, status: "completed", conclusion: "success", created_at: iso(t2 + 2_000) },
    ];
    await sweepFallbackResults(clock);
    expect(rows.map((r) => r.runId)).toEqual(["101", "102"]);
    expect(rows.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
    expect(rows.some((r) => r.runId === "555")).toBe(false);
  });

  it("a run another row already claimed is not taken again, and a run older than the dispatch is ignored", async () => {
    rows = [{ ...dispatchedRow(1, WINDOW + 5 * MIN), runId: "201", status: "succeeded" }, dispatchedRow(2, WINDOW + 10 * MIN)];
    clock = WINDOW + 20 * MIN;
    runList = [
      { id: 201, status: "completed", conclusion: "success", created_at: iso(WINDOW + 5 * MIN + 1_000) },
      { id: 300, status: "completed", conclusion: "success", created_at: iso(WINDOW + 10 * MIN - 30_000) },
    ];
    expect(await sweepFallbackResults(clock)).toEqual({ checked: 1, finished: 0 });
    expect(rows[1].runId).toBeNull();
  });

  it("1 (round 3): the dispatch time is the real clock at the POST, so a manual run made after the sweep's now but before the dispatch is never claimed", async () => {
    const sweepNow = WINDOW;
    const realDispatch = WINDOW + 5_000;
    await startFallback(job, WINDOW - 60_000, sweepNow, () => realDispatch);
    expect(rows[0].startedAt?.getTime()).toBe(realDispatch);
    clock = WINDOW + 10 * MIN;
    runList = [
      { id: 555, status: "completed", conclusion: "failure", created_at: iso(WINDOW + 2_000) },
      { id: 101, status: "completed", conclusion: "success", created_at: iso(realDispatch + 1_000) },
    ];
    await sweepFallbackResults(clock);
    expect(rows[0]).toMatchObject({ runId: "101", status: "succeeded" });
  });
  it("1 (round 3): two jobs dispatched in one sweep each claim their own run", async () => {
    const sweepNow = WINDOW;
    await startFallback(job, WINDOW - 60_000, sweepNow, () => WINDOW + 5_000);
    await startFallback({ ...job, id: "job-2" }, WINDOW - 60_000, sweepNow, () => WINDOW + 6_000);
    clock = WINDOW + 10 * MIN;
    runList = [
      { id: 301, status: "completed", conclusion: "success", created_at: iso(WINDOW + 6_000) },
      { id: 302, status: "completed", conclusion: "failure", created_at: iso(WINDOW + 8_000) },
    ];
    await sweepFallbackResults(clock);
    expect(rows.map((r) => [r.jobId, r.runId, r.status])).toEqual([["job-1", "301", "succeeded"], ["job-2", "302", "run_failed"]]);
  });
  it("5: a row stuck pending for over 10 minutes is swept to failed with an audit row", async () => {
    rows = [{ ...dispatchedRow(1, WINDOW), status: "pending", startedAt: null }];
    clock = WINDOW + 11 * MIN;
    await sweepFallbackResults(clock);
    expect(rows[0].status).toBe("failed");
    expect(vi.mocked(appendAudit).mock.calls.map((c) => c[0].action)).toEqual(["checkin.fallback_stuck"]);
  });
  it("5: a pending row under 10 minutes old is left alone", async () => {
    rows = [{ ...dispatchedRow(1, WINDOW), status: "pending", startedAt: null }];
    clock = WINDOW + 5 * MIN;
    await sweepFallbackResults(clock);
    expect(rows[0].status).toBe("pending");
  });

  it("6: a started row over 24 hours old with no result ends as Fallback result unknown, with an audit row", async () => {
    rows = [dispatchedRow(1, WINDOW)];
    clock = WINDOW + 25 * HOUR;
    await sweepFallbackResults(clock);
    expect(rows[0]).toMatchObject({ status: "unknown", line: "Fallback result unknown" });
    expect(vi.mocked(appendAudit).mock.calls.map((c) => c[0].action)).toEqual(["checkin.fallback_unknown"]);
    expect(calls).toEqual([]);
  });
});

describe("the dispatch request", () => {
  it("12: inputs reach the body exactly: the user's, then spooky_fallback", async () => {
    await startFallback({ ...job, fallback: { ...fb, inputs: { shows: "free,pro", dry: "no" } } }, WINDOW, clock);
    const post = posts()[0];
    expect(post.body).toBe(JSON.stringify({ ref: "main", inputs: { shows: "free,pro", dry: "no", spooky_fallback: "true" } }));
    expect(post.url).toBe("https://api.github.com/repos/acme/jobs/actions/workflows/backup.yml/dispatches");
  });
  it("12: with no user inputs the body carries only spooky_fallback, on the named ref", async () => {
    await startFallback({ ...job, fallback: { ...fb, ref: "release/v2" } }, WINDOW, clock);
    expect(posts()[0].body).toBe(JSON.stringify({ ref: "release/v2", inputs: { spooky_fallback: "true" } }));
  });
  it("7: repo, workflow, branch and run id are URL-encoded in the API path", async () => {
    const { dispatchWorkflow, listDispatchRuns } = await import("./github-dispatch");
    await dispatchWorkflow("user-1", "acme/jobs", "we ird.yml", {}, "main");
    expect(calls[0].url).toContain("/actions/workflows/we%20ird.yml/dispatches");
    await listDispatchRuns("user-1", "acme/jobs", "we ird.yml", "feat/x", WINDOW);
    expect(calls[1].url).toContain("/workflows/we%20ird.yml/runs?");
    expect(calls[1].url).toContain("branch=feat%2Fx");
    expect(calls[1].url).toContain("event=workflow_dispatch");
  });
  it("9: one audit row per attempt with who set it, repo, workflow and result, and no token", async () => {
    await startFallback(job, WINDOW, clock);
    await startFallback(job, WINDOW, clock);
    expect(appendAudit).toHaveBeenCalledTimes(1);
    const entry = vi.mocked(appendAudit).mock.calls[0][0];
    expect(entry).toMatchObject({ action: "checkin.fallback_dispatch", userId: "user-1", after: { configuredBy: "api_key:k1", repo: "acme/jobs", workflow: "backup.yml", ref: "main", result: "started" } });
    const everything = JSON.stringify([entry, rows]);
    expect(everything).not.toContain("ghs_");
    expect(everything).not.toContain("secret_installation_token");
  });
});

describe("validation", () => {
  it("7: workflow must be a plain .yml or .yaml file name", () => {
    for (const workflow of ["a/b.yml", "../x.yml", "a..b.yml", "x.sh", "x.yml/", "", ".yml"]) expect(() => cleanFallback({ repo: "o/n", workflow, ref: "main" }), workflow).toThrow(/workflow/);
    expect(cleanFallback({ repo: "o/n", workflow: "Daily_backup-1.yaml", ref: "main" })).toEqual({ repo: "o/n", workflow: "Daily_backup-1.yaml", ref: "main" });
  });
  it("7: repo must be owner/name", () => {
    for (const repo of ["name", "a/b/c", "a b/c", "o/../x", "/n", "o/"]) expect(() => cleanFallback({ repo, workflow: "a.yml", ref: "main" }), repo).toThrow(/repo/);
  });
  it("7: ref must be a valid git ref name of 200 characters or fewer", () => {
    for (const ref of ["", "a..b", "a b", "a~1", "a^", "a:b", "a?", "a*", "a[", "a\\b", "/a", "a/", "a//b", "a.", "a.lock", ".hidden", "a/.b", "@{x}", "x".repeat(201)]) expect(validRef(ref), ref).toBe(false);
    for (const ref of ["main", "release/v2.1", "feat/x_y-z", "v1.0.0", "x".repeat(200)]) expect(validRef(ref), ref).toBe(true);
  });
  it("13: bad key, reserved key, an 11th input, a non-string value and an oversized value are rejected", () => {
    const base = { repo: "o/n", workflow: "a.yml", ref: "main" };
    expect(() => cleanFallback({ ...base, inputs: { "1bad": "x" } })).toThrow(/bad name/);
    expect(() => cleanFallback({ ...base, inputs: { "has space": "x" } })).toThrow(/bad name/);
    expect(() => cleanFallback({ ...base, inputs: { ["k".repeat(65)]: "x" } })).toThrow(/bad name/);
    expect(() => cleanFallback({ ...base, inputs: { spooky_fallback: "false" } })).toThrow(/set by Spooky/);
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`k${i}`, "v"]));
    expect(() => cleanFallback({ ...base, inputs: ten })).toThrow(/at most 9/);
    expect(() => cleanFallback({ ...base, inputs: { a: 1 } })).toThrow(/must be a string/);
    expect(() => cleanFallback({ ...base, inputs: { a: true } })).toThrow(/must be a string/);
    expect(() => cleanFallback({ ...base, inputs: { a: null } })).toThrow(/must be a string/);
    expect(() => cleanFallback({ ...base, inputs: { a: "x".repeat(257) } })).toThrow(/256/);
    expect(() => cleanFallback({ ...base, inputs: { a: "line\nbreak" } })).toThrow(/control/);
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, "v".repeat(256)]));
    expect(cleanFallback({ ...base, inputs: nine })?.inputs).toEqual(nine);
  });
  it("null clears the fallback", () => {
    expect(cleanFallback(null)).toBeNull();
  });
});

describe("save-time checks", () => {
  const body = { repo: "acme/jobs", workflow: "a.yml", ref: "main" };
  it("3: a repo outside this account's connected repos is rejected, on update and on create, and nothing is saved", async () => {
    vi.mocked(locateRepo).mockResolvedValue(null);
    await expect(updateJobFromBody(actor, "job-1", { fallback: { ...body, repo: "other/their-repo" } })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("not a repo in your connected GitHub installation") });
    await expect(createJobFromBody(actor, { name: "Nightly", periodMinutes: 60, fallback: body })).rejects.toMatchObject({ status: 400 });
    expect(updateJob).not.toHaveBeenCalled();
    expect(createJob).not.toHaveBeenCalled();
  });
  it("3: the lookup is by account, so another account's repo fails even when one installation covers it", async () => {
    vi.mocked(locateRepo).mockImplementation(async (userId: string) => (userId === "user-2" ? ({ repo: { id: "n", name: "acme/jobs" }, accountNodeId: "a", connectionId: "c1" } as never) : null));
    await expect(updateJobFromBody(actor, "job-1", { fallback: body })).rejects.toMatchObject({ status: 400 });
    expect(locateRepo).toHaveBeenCalledWith("user-1", "acme/jobs");
  });
  it("3 (round 2): a person with no linked GitHub account is told to link one, and nothing is saved", async () => {
    accounts = [];
    await expect(updateJobFromBody(actor, "job-1", { fallback: body })).rejects.toMatchObject({ status: 400, message: "Link your GitHub account to set a fallback" });
    expect(LINK_GITHUB).toBe("Link your GitHub account to set a fallback");
    expect(updateJob).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
  it("3 (round 2): a linked account whose token is gone is told to link one", async () => {
    userToken.value = null;
    await expect(updateJobFromBody(actor, "job-1", { fallback: body })).rejects.toMatchObject({ message: LINK_GITHUB });
  });
  it("3 (round 2): the person's own token must show push access, and the App's token is never used for the check", async () => {
    pushAllowed = false;
    await expect(updateJobFromBody(actor, "job-1", { fallback: body })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("needs push access") });
    expect(updateJob).not.toHaveBeenCalled();
    pushAllowed = true;
    vi.mocked(updateJob).mockResolvedValue({ id: "job-1" } as never);
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(calls.filter((c) => c.url.endsWith("/repos/acme/jobs")).map((c) => c.auth)).toEqual(["Bearer gho_user_token", "Bearer gho_user_token"]);
    expect(JSON.stringify(calls.filter((c) => c.url.endsWith("/repos/acme/jobs")))).not.toContain("ghs_");
  });
  it("an own repo is saved, and null clears it", async () => {
    vi.mocked(updateJob).mockResolvedValue({ id: "job-1" } as never);
    await updateJobFromBody(actor, "job-1", { fallback: { ...body, inputs: { x: "1" } } });
    expect(updateJob).toHaveBeenLastCalledWith("user-1", "job-1", { fallback: { ...body, inputs: { x: "1" } } }, "api_key:k1");
    await updateJobFromBody(actor, "job-1", { fallback: null });
    expect(updateJob).toHaveBeenLastCalledWith("user-1", "job-1", { fallback: null }, "api_key:k1");
  });
  it("13: a reserved or bad input is rejected at save time with a 400", async () => {
    await expect(updateJobFromBody(actor, "job-1", { fallback: { ...body, inputs: { spooky_fallback: "x" } } })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("set by Spooky") });
    expect(updateJob).not.toHaveBeenCalled();
  });
});

describe("B21b v2: the save-time check logs, never refuses", () => {
  const body = { repo: "acme/jobs", workflow: "a.yml", ref: "main" };
  const auditChecks = () => vi.mocked(appendAudit).mock.calls.map(([e]) => e).filter((e) => e.action === "checkin.fallback_check");
  beforeEach(() => { vi.mocked(updateJob).mockResolvedValue({ id: "job-1" } as never); vi.mocked(createJob).mockResolvedValue({ id: "job-9" } as never); });

  it("a save to an active workflow writes one audit row with wouldRefuse false, and the response is unchanged", async () => {
    const warnings: string[][] = [];
    const out = await updateJobFromBody(actor, "job-1", { fallback: body }, (w) => warnings.push(w));
    expect(out).toEqual({ id: "job-1" });
    expect(warnings).toEqual([[]]);
    expect(auditChecks()).toEqual([expect.objectContaining({ actor: "api_key:k1", userId: "user-1", target: "checkin:job-1", after: { repo: "acme/jobs", workflow: "a.yml", ref: "main", actions: "active", file: "ok", wouldRefuse: false } })]);
  });
  it("the Actions read uses the installation token and the file read uses the person's own token", async () => {
    await updateJobFromBody(actor, "job-1", { fallback: body });
    const state = calls.find((c) => /\/actions\/workflows\/a\.yml$/.test(c.url))!;
    const file = calls.find((c) => c.url.includes("/contents/.github/workflows/a.yml?ref=main"))!;
    expect(state.auth).toBe("Bearer ghs_secret_installation_token");
    expect(file.auth).toBe("Bearer gho_user_token");
  });
  it("a save to a disabled workflow returns the job plus a warning, and the audit row records inactive", async () => {
    wfState = { status: 200, state: "disabled_manually" };
    const warnings: string[][] = [];
    const out = await updateJobFromBody(actor, "job-1", { fallback: body }, (w) => warnings.push(w));
    expect(out).toEqual({ id: "job-1" });
    expect(warnings).toEqual([["a.yml is disabled on GitHub (disabled_manually). Enable it, or Spooky's fallback runs will fail to start."]]);
    expect(auditChecks()[0].after).toMatchObject({ actions: "inactive:disabled_manually", wouldRefuse: true });
    expect(updateJob).toHaveBeenCalled();
  });
  it("a workflow GitHub does not know is saved, recorded not_found, and adds no warning", async () => {
    wfState = { status: 404 };
    const warnings: string[][] = [];
    await createJobFromBody(actor, { name: "Nightly", periodMinutes: 60, fallback: body }, { onWarnings: (w) => warnings.push(w) });
    expect(createJob).toHaveBeenCalled();
    expect(warnings).toEqual([[]]);
    expect(auditChecks()[0]).toMatchObject({ target: "checkin:job-9", after: { actions: "not_found", wouldRefuse: true } });
  });
  it("a save whose file read gets 403 saves, and the audit row has no file field", async () => {
    wfFile = { status: 403 };
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(updateJob).toHaveBeenCalled();
    expect(auditChecks()[0].after).toMatchObject({ actions: "active", wouldRefuse: false });
    expect(auditChecks()[0].after).not.toHaveProperty("file");
  });
  it("a file read that 404s or hangs past its timeout also leaves file out, never a refusal", async () => {
    wfFile = { status: 404 };
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(auditChecks()[0].after).toMatchObject({ wouldRefuse: false });
    expect(auditChecks()[0].after).not.toHaveProperty("file");
    wfFile = "hang";
    vi.useFakeTimers();
    const saving = updateJobFromBody(actor, "job-1", { fallback: body });
    await vi.advanceTimersByTimeAsync(9_000);
    await saving;
    vi.useRealTimers();
    expect(auditChecks()[1].after).toMatchObject({ wouldRefuse: false });
    expect(auditChecks()[1].after).not.toHaveProperty("file");
  });
  it("a file that lacks spooky_fallback saves, and the audit row names the problem code", async () => {
    wfFile = { status: 200, text: NO_INPUT_WORKFLOW };
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(updateJob).toHaveBeenCalled();
    expect(auditChecks()[0].after).toMatchObject({ file: "missing_spooky_fallback", wouldRefuse: true });
  });
  it("an Actions read that fails is recorded as error and saves", async () => {
    wfState = { status: 500 };
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(auditChecks()[0].after).toMatchObject({ actions: "error", wouldRefuse: false });
  });
  it("clearing the fallback runs no check and writes no check row", async () => {
    await updateJobFromBody(actor, "job-1", { fallback: null });
    expect(auditChecks()).toEqual([]);
    expect(calls).toEqual([]);
  });
  it("no token or file text enters the audit row", async () => {
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(JSON.stringify(vi.mocked(appendAudit).mock.calls)).not.toMatch(/gho_|ghs_|workflow_dispatch/);
  });
});

describe("B21b v2: block mode (unit only)", () => {
  const base = { repo: "acme/jobs", workflow: "a.yml", ref: "main", actions: "active", file: "ok", wouldRefuse: false, messages: [] as string[] };
  it("ships in log mode", () => { expect(FALLBACK_CHECK_MODE).toBe("log"); });
  it("log mode never refuses, even a check that would", () => {
    const check = { ...base, actions: "not_found", wouldRefuse: true, messages: ["x"] };
    expect(fallbackBlockMessage(check)).toBeNull();
    expect(fallbackBlockMessage(check, "log")).toBeNull();
  });
  it("block mode refuses with the snippet messages", async () => {
    wfFile = { status: 200, text: NO_INPUT_WORKFLOW };
    const check = await runFallbackCheck("user-1", { repo: "acme/jobs", workflow: "a.yml", ref: "main" });
    const message = fallbackBlockMessage(check, "block");
    expect(message).toContain("fallback.workflow: a.yml doesn't declare the spooky_fallback input");
    expect(message).toContain('        default: "false"');
    expect(fallbackBlockMessage({ ...base }, "block")).toBeNull();
  });
  it("block mode refuses a disabled workflow with its state", async () => {
    wfState = { status: 200, state: "disabled_inactivity" };
    const check = await runFallbackCheck("user-1", { repo: "acme/jobs", workflow: "a.yml", ref: "main" });
    expect(fallbackBlockMessage(check, "block")).toContain("is not active on GitHub (disabled_inactivity)");
  });
});

describe("B21b v2: dispatch 422 mapping", () => {
  it("maps unexpected inputs and a disabled workflow to short lines", () => {
    expect(dispatch422Reason("Unexpected inputs provided: [\"spooky_fallback\"]", "backup.yml")).toBe("backup.yml doesn't declare spooky_fallback");
    expect(dispatch422Reason("Workflow is disabled", "backup.yml")).toBe("backup.yml is disabled on GitHub");
    expect(dispatch422Reason("Validation failed", "backup.yml")).toBeNull();
  });
  it("the incident line reads Fallback failed to start: <hint>, within the 100-character cap", async () => {
    dispatchStatus = 422;
    dispatchBody = JSON.stringify({ message: "Unexpected inputs provided: [\"spooky_fallback\"]" });
    expect(await startFallback(job, WINDOW, WINDOW)).toBe("Fallback failed to start: backup.yml doesn't declare spooky_fallback");
    dispatchBody = JSON.stringify({ message: "Workflow is disabled" });
    expect(await startFallback(job, WINDOW + DAY, WINDOW + DAY)).toBe("Fallback failed to start: backup.yml is disabled on GitHub");
    dispatchBody = JSON.stringify({ message: "Unexpected inputs provided" });
    const long = { ...job, fallback: { ...fb, workflow: `${"a".repeat(95)}.yml` } };
    const line = await startFallback(long, WINDOW + 2 * DAY, WINDOW + 2 * DAY);
    expect(line!.slice("Fallback failed to start: ".length).length).toBeLessThanOrEqual(100);
  });
  it("any other 422 keeps the generic reason", async () => {
    dispatchStatus = 422;
    dispatchBody = JSON.stringify({ message: "Validation failed" });
    expect(await startFallback(job, WINDOW, WINDOW)).toBe("Fallback failed to start: http 422");
  });
});

describe("B21b v2: the audit log only grows", () => {
  it("the new code never updates or deletes audit rows", () => {
    for (const file of ["fallback-check.ts", "fallback-workflow.ts"]) {
      const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(text).not.toMatch(/delete\(\s*schema\.auditLog|update\(\s*schema\.auditLog|delete from audit|update audit_log/i);
    }
  });
});

describe("B21b v2 round 2: a 404 from Actions is not always a missing workflow", () => {
  const body = { repo: "acme/jobs", workflow: "a.yml", ref: "main" };
  beforeEach(() => { vi.mocked(updateJob).mockResolvedValue({ id: "job-1" } as never); });
  it("a workflow 404 on a repo the installation can see is not_found", async () => {
    wfState = { status: 404 };
    await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(vi.mocked(appendAudit).mock.calls.map(([e]) => e).find((e) => e.action === "checkin.fallback_check")!.after).toMatchObject({ actions: "not_found" });
  });
  it("a workflow 404 on a repo the installation can't see is not_installed, saved, and never called missing", async () => {
    wfState = { status: 404 };
    installationSeesRepo = false;
    const out = await updateJobFromBody(actor, "job-1", { fallback: body });
    expect(out).toEqual({ id: "job-1" });
    const after = vi.mocked(appendAudit).mock.calls.map(([e]) => e).find((e) => e.action === "checkin.fallback_check")!.after;
    expect(after).toMatchObject({ actions: "not_installed", wouldRefuse: true });
    const check = await runFallbackCheck("user-1", { repo: "acme/jobs", workflow: "a.yml", ref: "main" });
    expect(check.messages.join(" ")).toContain("Spooky's GitHub App can't see acme/jobs");
    expect(check.messages.join(" ")).not.toMatch(/not found|missing/i);
  });
  it("the save response carries the check result for verify-live, with no secrets", async () => {
    const seen: { actions: string; file?: string }[] = [];
    await updateJobFromBody(actor, "job-1", { fallback: body }, undefined, (c) => seen.push({ actions: c.actions, file: c.file }));
    expect(seen).toEqual([{ actions: "active", file: "ok" }]);
  });
});

describe("B21b v2 round 2: the 422 names the input GitHub reports", () => {
  it("spooky_fallback only when that is the name; otherwise the input's own name", () => {
    expect(dispatch422Reason('Unexpected inputs provided: ["spooky_fallback"]', "b.yml")).toBe("b.yml doesn't declare spooky_fallback");
    expect(dispatch422Reason('Unexpected inputs provided: ["target"]', "b.yml")).toBe("b.yml doesn't declare input target");
    expect(dispatch422Reason('Unexpected inputs provided: ["target", "spooky_fallback"]', "b.yml")).toBe("b.yml doesn't declare spooky_fallback");
    expect(dispatch422Reason("Unexpected inputs provided", "b.yml")).toBe("b.yml doesn't declare an input Spooky sends");
  });
});

describe("B21c: fallback.maxPerDay lowers a job's daily cap", () => {
  const capped = (maxPerDay: unknown) => ({ ...job, fallback: { ...fb, maxPerDay } as StoredFallback });
  const STARTED = "Fallback started: backup.yml on acme/jobs";
  const body = { repo: "acme/jobs", workflow: "a.yml", ref: "main" };
  it("1: maxPerDay 1 blocks the 2nd dispatch within 24 h", async () => {
    expect(await startFallback(capped(1), WINDOW, clock)).toBe(STARTED);
    clock = WINDOW + HOUR;
    expect(await startFallback(capped(1), clock, clock)).toBe(LINE_SKIPPED);
    expect(posts()).toHaveLength(1);
  });
  it("1: maxPerDay 2 blocks the 3rd", async () => {
    for (let m = 0; m < 4; m += 1) { clock = WINDOW + m * HOUR; await startFallback(capped(2), clock, clock); }
    expect(posts()).toHaveLength(2);
  });
  it("2: leaving it out keeps today's cap of 3", async () => {
    for (let m = 0; m < 5; m += 1) { clock = WINDOW + m * MIN; await startFallback(job, clock, clock); }
    expect(posts()).toHaveLength(3);
  });
  it("4: the account hourly cap still applies, whatever a job's own cap", async () => {
    const results: (string | null)[] = [];
    for (let i = 0; i < CAP_PER_ACCOUNT_HOUR + 2; i += 1) results.push(await startFallback({ ...capped(2), id: `job-${i}` }, WINDOW, clock));
    expect(posts()).toHaveLength(CAP_PER_ACCOUNT_HOUR);
    expect(results.slice(CAP_PER_ACCOUNT_HOUR)).toEqual([LINE_SKIPPED, LINE_SKIPPED]);
  });
  it("pre-mortem: a stored value above 3, or a bad one, is clamped to 3 at dispatch", async () => {
    expect([effectiveJobCap(7), effectiveJobCap(0), effectiveJobCap(-2), effectiveJobCap("2"), effectiveJobCap(undefined), effectiveJobCap(2)]).toEqual([3, 1, 1, 3, 3, 2]);
    for (let m = 0; m < 6; m += 1) { clock = WINDOW + m * MIN; await startFallback(capped(99), clock, clock); }
    expect(posts()).toHaveLength(3);
  });
  it("pre-mortem: the audit rows record the effective cap", async () => {
    await startFallback(capped(1), WINDOW, clock);
    clock = WINDOW + HOUR;
    await startFallback(capped(1), clock, clock);
    await startFallback(capped(50), clock + MIN, clock + MIN);
    const calls = vi.mocked(appendAudit).mock.calls.map((c) => c[0]);
    expect(calls.find((c) => c.action === "checkin.fallback_dispatch")?.after).toMatchObject({ cap: 1 });
    expect(calls.find((c) => c.action === "checkin.fallback_skipped")?.after).toMatchObject({ cap: 1, result: "limit_reached" });
  });
  it("accepts 1, 2 and 3 and keeps the value; leaving it out adds no key", () => {
    for (const n of [1, 2, 3]) expect(cleanFallback({ ...body, maxPerDay: n })).toEqual({ ...body, maxPerDay: n });
    expect(cleanFallback(body)).toEqual(body);
  });
  it.each([0, 4, 1.5, "2", -1, null, NaN])("3: maxPerDay %j returns 422 naming the input, on create and update", async (bad) => {
    const want = { status: 422, message: "fallback.maxPerDay must be 1, 2 or 3" };
    await expect(updateJobFromBody(actor, "job-1", { fallback: { ...body, maxPerDay: bad } })).rejects.toMatchObject(want);
    await expect(createJobFromBody(actor, { name: "Nightly", periodMinutes: 60, fallback: { ...body, maxPerDay: bad } })).rejects.toMatchObject(want);
    expect(updateJob).not.toHaveBeenCalled();
    expect(createJob).not.toHaveBeenCalled();
  });
  it.each([0, 4, 1.5, "2", -1])("3: maxPerDay %j is refused the same way through MCP create_job and update_job", async (bad) => {
    const tools = toolsFor(actor);
    const fallback = { ...body, maxPerDay: bad };
    await expect(tools.create_job.run({ name: "Nightly", periodMinutes: 60, fallback })).rejects.toThrow("fallback.maxPerDay must be 1, 2 or 3");
    await expect(tools.update_job.run({ job_id: "6b1a1f0e-0000-4000-8000-000000000001", fallback })).rejects.toThrow("fallback.maxPerDay must be 1, 2 or 3");
  });
  it("a valid maxPerDay is saved through update", async () => {
    vi.mocked(updateJob).mockResolvedValue({ id: "job-1" } as never);
    await updateJobFromBody(actor, "job-1", { fallback: { ...body, maxPerDay: 1 } });
    expect(updateJob).toHaveBeenLastCalledWith("user-1", "job-1", { fallback: { ...body, maxPerDay: 1 } }, "api_key:k1");
  });
});
