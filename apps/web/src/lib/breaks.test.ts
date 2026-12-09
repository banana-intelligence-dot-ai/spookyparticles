import { beforeEach, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb } from "@/db";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/api-error";
import { createJob } from "@/lib/checkins";
import { MAX_PROBES_PER_ACCOUNT, probeRoomLeft } from "@/lib/probes";
import { toolsFor } from "@/lib/mcp/tools";
import { handleMessage } from "@/lib/mcp/protocol";
import { listBreaks, reportBreak } from "./breaks";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("@/lib/checkins")>(), createJob: vi.fn() }));
vi.mock("@/lib/probes", async (original) => ({ ...await original<typeof import("@/lib/probes")>(), probeRoomLeft: vi.fn() }));

const NOW = Date.parse("2026-12-04T12:00:00Z");
const DAY = 86_400_000;
const actor = (scopes: Actor["scopes"] = ["read", "write"]): Actor => ({ userId: "user-1", via: "api_key", scopes, apiKeyId: "k1", label: "api_key:k1" });
const dialect = new PgDialect();

type BreakRow = { id: string; userId: string; what: string; howToSee: string; noticedBy: string; noticedAt: Date; project: string | null; checkJobId: string | null; createdAt: Date };
let breakRows: BreakRow[];
let jobs: Record<string, unknown>[];
let whereSql: string[];

/** In-memory breaks table. The where clause is compiled by drizzle and its parameters filter the rows, so the since filter is real. */
function filtered(cond: unknown): BreakRow[] {
  const q = dialect.sqlToQuery(cond as never);
  whereSql.push(q.sql);
  const [userId, since] = q.params as [string, string | Date];
  return breakRows.filter((r) => r.userId === userId && r.noticedAt.getTime() >= new Date(since).getTime());
}
const db = {
  insert: () => ({ values: (v: Omit<BreakRow, "id" | "createdAt">) => ({ returning: async () => {
    const row = { ...v, id: `00000000-0000-4000-8000-${String(breakRows.length + 1).padStart(12, "0")}`, createdAt: new Date(NOW) } as BreakRow;
    breakRows.push(row);
    return [row];
  } }) }),
  select: (selection?: Record<string, unknown>) => ({ from: () => ({ where: (cond: unknown) => {
    const rows = filtered(cond);
    if (selection && "total" in selection) {
      expect(dialect.sqlToQuery(selection.spookyFirst as never).sql).toMatch(/count\(\*\) filter \(where .*noticed_by.* = 'spooky'\)/);
      return Promise.resolve([{ total: rows.length, spookyFirst: rows.filter((r) => r.noticedBy === "spooky").length }]);
    }
    const sorted = [...rows].sort((a, b) => b.noticedAt.getTime() - a.noticedAt.getTime());
    return { orderBy: () => ({ limit: async (n: number) => sorted.slice(0, n) }) };
  } }) }),
};

const probe = { url: "https://example.com/api/health", expect: [{ path: "ok", op: "eq", value: true }] };
const check = (over: Record<string, unknown> = {}) => ({ name: "Health stays ok", schedule: "0 * * * *", timeZone: "UTC", probe, failingSample: { ok: false, error: "db down" }, ...over });
const base = { what: "Health endpoint said ok false", howToSee: "GET /api/health returns ok false", noticedBy: "user" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  breakRows = [];
  jobs = [];
  whereSql = [];
  vi.mocked(getDb).mockReturnValue(db as never);
  vi.mocked(probeRoomLeft).mockResolvedValue(true);
  vi.mocked(createJob).mockImplementation(async (input) => {
    const job = { id: "11111111-1111-4111-8111-111111111111", name: input.name, probe: input.probe, schedule: input.schedule, pingUrl: "https://spooky.example/api/ping/SECRETTOKEN" };
    jobs.push(job);
    return job as never;
  });
});

async function refused(run: () => Promise<unknown>): Promise<ApiError> {
  const err = await run().then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

it("a break with no check saves one row and no job", async () => {
  const out = await reportBreak(actor(), { ...base, project: "me/app" });
  expect(breakRows).toHaveLength(1);
  expect(jobs).toHaveLength(0);
  expect(createJob).not.toHaveBeenCalled();
  expect(breakRows[0]).toMatchObject({ userId: "user-1", what: base.what, howToSee: base.howToSee, noticedBy: "user", project: "me/app", checkJobId: null });
  expect(breakRows[0].noticedAt.getTime()).toBe(NOW);
  expect(out.check).toBeNull();
  expect(out.proof).toBeNull();
});

it("a check whose rules fail on failingSample saves the job and the row, linked by checkJobId", async () => {
  const out = await reportBreak(actor(), { ...base, check: check() });
  expect(jobs).toHaveLength(1);
  expect(breakRows).toHaveLength(1);
  expect(breakRows[0].checkJobId).toBe(jobs[0].id);
  expect(out.check?.id).toBe(jobs[0].id);
  expect(out.proof).toBe("fails_on_broken_output");
  expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", name: "Health stays ok", probe, schedule: "0 * * * *" }));
});

it("a check whose rules pass on failingSample returns 400 check_passes_old_case and writes nothing", async () => {
  const before = { jobs: jobs.length, breaks: breakRows.length };
  const err = await refused(() => reportBreak(actor(), { ...base, check: check({ failingSample: { ok: true } }) }));
  expect(err.status).toBe(400);
  expect(err.code).toBe("check_passes_old_case");
  expect(err.message).toBe("This check passes on the broken output, so it would not have caught this break.");
  expect({ jobs: jobs.length, breaks: breakRows.length }).toEqual(before);
  expect(createJob).not.toHaveBeenCalled();
});

it.each([
  ["a page probe", { probe: { url: "https://example.com/", page: { answer: ["example.com"] } } }, "check", "check.probe must be a JSON check (url and expect)"],
  ["a missing failingSample", { failingSample: undefined }, "failingSample", null],
  ["a 300 KB sample", { failingSample: { blob: "x".repeat(300 * 1024) } }, "failingSample", null],
] as const)("%s returns 400 and writes nothing", async (_label, over, code, message) => {
  const err = await refused(() => reportBreak(actor(), { ...base, check: check(over) }));
  expect(err.status).toBe(400);
  expect(err.code).toBe(code);
  if (message) expect(err.message).toBe(message);
  expect(jobs).toHaveLength(0);
  expect(breakRows).toHaveLength(0);
  expect(createJob).not.toHaveBeenCalled();
});

it(`an account at MAX_PROBES_PER_ACCOUNT (${MAX_PROBES_PER_ACCOUNT}) gets 400 and no row`, async () => {
  vi.mocked(probeRoomLeft).mockResolvedValue(false);
  const err = await refused(() => reportBreak(actor(), { ...base, check: check() }));
  expect(err.status).toBe(400);
  expect(jobs).toHaveLength(0);
  expect(breakRows).toHaveLength(0);
});

it("refuses bad break fields with 400 before any write", async () => {
  for (const [body, code] of [
    [{ ...base, what: "x" }, "what"],
    [{ ...base, howToSee: "y".repeat(501) }, "howToSee"],
    [{ ...base, noticedBy: "robot" }, "noticedBy"],
    [{ ...base, project: "p".repeat(121) }, "project"],
    [{ ...base, noticedAt: new Date(NOW + 6 * 60_000).toISOString() }, "noticedAt"],
    [{ ...base, noticedAt: new Date(NOW - 366 * DAY).toISOString() }, "noticedAt"],
    [{ ...base, noticedAt: "yesterday" }, "noticedAt"],
    [{ ...base, noticedAt: "12/04/2026" }, "noticedAt"],
    [{ ...base, noticedAt: "2026-12-04" }, "noticedAt"],
    [{ ...base, noticedAt: "2026-12-04T10:00:00" }, "noticedAt"],
  ] as const) {
    const err = await refused(() => reportBreak(actor(), body as Record<string, unknown>));
    expect([err.status, err.code]).toEqual([400, code]);
  }
  expect(breakRows).toHaveLength(0);
  expect(jobs).toHaveLength(0);
});

it("noticedAt accepts a full ISO time with a zone inside the window", async () => {
  for (const [noticedAt, ms] of [["2026-12-04T10:00:00Z", Date.parse("2026-12-04T10:00:00Z")], ["2026-12-04T02:00:00.123-08:00", Date.parse("2026-12-04T10:00:00.123Z")]] as const) {
    const out = await reportBreak(actor(), { ...base, noticedAt });
    expect(out.break.noticedAt).toBe(new Date(ms).toISOString());
  }
  expect(breakRows).toHaveLength(2);
});

it("a value from failingSample that a rule fails on never appears in the response", async () => {
  const marker = "sk_live_marker_7Q";
  const out = await reportBreak(actor(), { ...base, check: check({ failingSample: { ok: marker } }) });
  expect(JSON.stringify(out)).not.toContain(marker);
  expect(out.proof).toBe("fails_on_broken_output");
  const mcp = JSON.stringify(await call(["read", "write"], "report_break", { ...base, check: check({ failingSample: { ok: marker } }) }));
  expect(mcp).toContain("fails_on_broken_output");
  expect(mcp).not.toContain(marker);
});

it("failingSample is not in the stored row or the response", async () => {
  const marker = "FAILING-SAMPLE-MARKER";
  const out = await reportBreak(actor(), { ...base, check: check({ failingSample: { ok: false, marker } }) });
  expect(JSON.stringify(breakRows)).not.toContain(marker);
  expect(JSON.stringify(jobs)).not.toContain(marker);
  expect(JSON.stringify(out)).not.toContain(marker);
  expect(JSON.stringify(out)).not.toContain("failingSample");
  expect(vi.mocked(createJob).mock.calls[0][0]).not.toHaveProperty("failingSample");
});

it("listBreaks score: spooky, agent, spooky gives 2 of 3; an older row is not counted", async () => {
  const at = (ms: number) => new Date(NOW - ms);
  for (const [noticedBy, noticedAt] of [["spooky", at(DAY)], ["agent", at(2 * DAY)], ["spooky", at(3 * DAY)], ["spooky", at(40 * DAY)]] as const) {
    breakRows.push({ id: `id-${breakRows.length}`, userId: "user-1", what: "w", howToSee: "h", noticedBy, noticedAt, project: null, checkJobId: null, createdAt: noticedAt });
  }
  breakRows.push({ id: "other", userId: "user-2", what: "w", howToSee: "h", noticedBy: "person", noticedAt: at(DAY), project: null, checkJobId: null, createdAt: at(DAY) });
  const out = await listBreaks("user-1");
  expect(out.score).toEqual({ since: new Date(NOW - 30 * DAY).toISOString(), total: 3, spookyFirst: 2, share: 2 / 3 });
  expect(out.breaks.map((b) => b.noticedBy)).toEqual(["spooky", "agent", "spooky"]);
  expect(whereSql.every((s) => /"noticed_at" >= \$2/.test(s))).toBe(true);
  const wider = await listBreaks("user-1", new Date(NOW - 60 * DAY).toISOString());
  expect(wider.score).toMatchObject({ total: 4, spookyFirst: 3, share: 3 / 4 });
});

it("listBreaks with no rows gives share null and refuses a bad since", async () => {
  expect((await listBreaks("user-1")).score).toMatchObject({ total: 0, spookyFirst: 0, share: null });
  const err = await refused(() => listBreaks("user-1", "not a date"));
  expect([err.status, err.code]).toEqual([400, "since"]);
});

async function call(scopes: Actor["scopes"], name: string, args: Record<string, unknown> = {}) {
  return handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, toolsFor(actor(scopes)));
}

it("a read key cannot call report_break; list_breaks works with a read key", async () => {
  const read = toolsFor(actor(["read"]));
  expect(read.report_break).toBeUndefined();
  expect(read.list_breaks.annotations.readOnlyHint).toBe(true);
  expect(JSON.stringify(await call(["read"], "report_break", base))).toMatch(/unknown tool|not found|Unknown/i);
  expect(breakRows).toHaveLength(0);
  const listed = JSON.stringify(await call(["read"], "list_breaks", {}));
  expect(listed).toContain("\"spookyFirst\"");
  expect(listed).not.toContain("isError\":true");
});

it("report_break over MCP runs the shared core and hides the check-in link", async () => {
  const out = JSON.stringify(await call(["read", "write"], "report_break", { ...base, check: check() }));
  expect(breakRows).toHaveLength(1);
  expect(breakRows[0].checkJobId).toBe(jobs[0].id);
  expect(out).not.toContain("SECRETTOKEN");
  const refusedOut = JSON.stringify(await call(["read", "write"], "report_break", { ...base, check: check({ failingSample: { ok: true } }) }));
  expect(refusedOut).toContain("would not have caught this break");
  expect(breakRows).toHaveLength(1);
});
