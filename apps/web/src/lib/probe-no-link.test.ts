/**
 * Brief 2026-12-04 probe-no-link: a check Spooky runs itself (any job with a probe) never hands out
 * its check-in link, and a ping on that link records nothing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", async (original) => ({ ...await original<typeof import("@/lib/env")>(), appUrl: () => "https://spooky.example" }));
const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["read", "write"] } as unknown as Actor;
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => actor }));
vi.mock("@/lib/net-safety", async (original) => ({
  ...await original<typeof import("@/lib/net-safety")>(),
  resolvePublic: vi.fn().mockResolvedValue([{ address: "203.0.113.7", family: 4 }]),
  pinnedGet: vi.fn(),
}));

const { GET: LIST, POST: CREATE } = await import("@/app/api/v1/checkins/route");
const { GET: PING } = await import("@/app/api/ping/[token]/route");
const { GET: PING_SUFFIX } = await import("@/app/api/ping/[token]/[suffix]/route");
const { POST: STATS } = await import("@/app/api/ping/[token]/stats/route");
const { toolsFor } = await import("@/lib/mcp/tools");
const { handleMessage } = await import("@/lib/mcp/protocol");
const { runDueProbes } = await import("@/lib/probes");
const { pinnedGet } = await import("@/lib/net-safety");

// ---------- A small in-memory stand-in for the database ----------
type Row = Record<string, unknown>;
const dialect = new PgDialect();
let jobs: Row[];
let pings: Row[];
let stats: Row[];
let jobWrites: number;

function matches(row: Row, where: SQL | undefined): boolean {
  if (!where) return true;
  const { sql, params } = dialect.sqlToQuery(where);
  for (const [col, key] of [["token", "token"], ["id", "id"], ["user_id", "userId"]] as const) {
    const m = sql.match(new RegExp(`"${col}" = \\$(\\d+)`));
    if (m && row[key] !== params[Number(m[1]) - 1]) return false;
  }
  const ne = sql.match(/"status" <> \$(\d+)/);
  if (ne && row.status === params[Number(ne[1]) - 1]) return false;
  if (/"probe" is null/.test(sql) && row.probe != null) return false;
  if (/"probe" is not null/.test(sql) && row.probe == null) return false;
  return true;
}

function chain(run: (ctx: { table?: unknown; where?: SQL; set?: Row; values?: Row }) => unknown) {
  const ctx: { table?: unknown; where?: SQL; set?: Row; values?: Row } = {};
  const proxy: Record<string | symbol, unknown> = new Proxy({}, {
    get(_t, key) {
      if (key === "then") return (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(() => run(ctx)).then(res, rej);
      if (key === "from") return (t: unknown) => { ctx.table = t; return proxy; };
      if (key === "where") return (w: SQL) => { ctx.where = w; return proxy; };
      if (key === "set") return (v: Row) => { ctx.set = v; return proxy; };
      if (key === "values") return (v: Row) => { ctx.values = v; return proxy; };
      return () => proxy;
    },
  }) as Record<string | symbol, unknown>;
  return proxy;
}

const fakeDb = {
  select: () => chain((ctx) => ctx.table === schema.checkinJobs ? jobs.filter((r) => matches(r, ctx.where)) : []),
  insert: (table: unknown) => chain((ctx) => {
    if (table === schema.checkinPings) { pings.push(ctx.values!); return [ctx.values]; }
    if (table === schema.checkinStats) { stats.push(ctx.values!); return [ctx.values]; }
    if (table === schema.checkinJobs) { const row = { ...base("new-job", "tok_new", null), ...ctx.values, id: `job-${jobs.length + 1}` }; jobs.push(row); return [row]; }
    return [];
  }),
  update: (table: unknown) => chain((ctx) => {
    if (table !== schema.checkinJobs) return [];
    const hit = jobs.filter((r) => matches(r, ctx.where));
    for (const r of hit) { Object.assign(r, ctx.set); jobWrites++; }
    return hit.map((r) => ({ ...r }));
  }),
  delete: () => chain(() => []),
  execute: async () => ({ rows: [] }),
};

const NOW = Date.parse("2026-12-04T12:00:00Z");
const FEED = { url: "https://example.com/feed.xml", feed: { newestWithinHours: 24 } };
const PROBE_TOKEN = "tok_probe_secret_9f3a";
const PLAIN_TOKEN = "tok_plain_secret_77c1";

function base(id: string, token: string, probe: unknown): Row {
  return {
    id, userId: "user-1", name: probe ? "News feed" : "Nightly backup", token, factory: null, metricName: null, project: null, owner: null,
    alertMode: null, maxRunMinutes: null, minCount: null, valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null,
    source: "manual", path: null, schedule: probe ? "0 * * * *" : null, timeZone: probe ? "UTC" : null, probe, evidenceState: null,
    periodMinutes: 60, graceMinutes: 10, status: "up", lastPingAt: new Date(NOW - 3 * 3_600_000), lastPingKind: "ok", lastNote: null,
    nextDueAt: new Date(NOW - 2 * 3_600_000), pausedUntil: null, missCount: 0, createdAt: new Date(NOW - 2 * 86_400_000), scheduleChangedAt: null,
    updatedAt: new Date(NOW - 3 * 3_600_000), lastEvidenceCheckedAt: null, externalRef: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  jobs = [base("probe-1", PROBE_TOKEN, FEED), base("plain-1", PLAIN_TOKEN, null)];
  pings = [];
  stats = [];
  jobWrites = 0;
  vi.mocked(getDb).mockReturnValue(fakeDb as never);
});

const post = (body: unknown) => CREATE(new Request("https://spooky.example/api/v1/checkins", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), undefined);
type Tool = { run: (input: Record<string, unknown>) => Promise<unknown> };
const tool = (name: string) => (toolsFor(actor) as unknown as Record<string, Tool>)[name];

// ---------- Part 1: no link in any response for a probe job ----------
describe("Part 1: a probe job's responses carry no check-in link", () => {
  it("REST POST /api/v1/checkins with a feed probe returns no pingUrl and no curl; a plain job gets both", async () => {
    const res = await post({ name: "Feed watch", schedule: "0 * * * *", timeZone: "UTC", probe: FEED });
    expect(res.status).toBe(201);
    const body = await res.json() as { job: { pingUrl: string | null }; curl?: string };
    expect(body.job.pingUrl).toBeNull();
    expect("curl" in body).toBe(false);
    expect(JSON.stringify(body)).not.toContain("/api/ping/");

    const plain = await (await post({ name: "Plain job", periodMinutes: 60 })).json() as { job: { pingUrl: string | null }; curl?: string };
    expect(plain.job.pingUrl).toMatch(/^https:\/\/spooky\.example\/api\/ping\//);
    expect(plain.curl).toContain(plain.job.pingUrl);
  });

  it("REST GET /api/v1/checkins lists a probe job without its link, and a plain job with it", async () => {
    const body = await (await LIST(new Request("https://spooky.example/api/v1/checkins"), undefined)).json() as { jobs: { id: string; pingUrl: string | null }[] };
    const probe = body.jobs.find((j) => j.id === "probe-1")!;
    expect(probe.pingUrl).toBeNull();
    expect(JSON.stringify(probe)).not.toContain("/api/ping/");
    expect(JSON.stringify(body)).not.toContain(PROBE_TOKEN);
    expect(body.jobs.find((j) => j.id === "plain-1")!.pingUrl).toContain(`/api/ping/${PLAIN_TOKEN}`);
  });

  it("REST GET exposes the Vercel external ref used to identify a discovered schedule", async () => {
    jobs.push({ ...base("vercel-1", "tok_vercel", null), source: "vercel", project: "sample-repo", path: "/api/nightly", schedule: "0 3 * * *", evidenceState: "ok", externalRef: "prj_sample:/api/nightly:nightly" });
    const body = await (await LIST(new Request("https://spooky.example/api/v1/checkins"), undefined)).json() as { jobs: { id: string; externalRef: string | null }[] };
    expect(body.jobs.find((j) => j.id === "vercel-1")?.externalRef).toBe("prj_sample:/api/nightly:nightly");
  });

  // Through the MCP protocol, so the assertion is on exactly what the client receives (text and structuredContent).
  const mcp = async (name: string, args: Record<string, unknown> = {}) =>
    JSON.stringify(await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, toolsFor(actor)));

  it("MCP create_job and list_jobs never carry a probe job's link, in the full serialized tool result (regression guard)", async () => {
    const made = await mcp("create_job", { name: "Feed watch", schedule: "0 * * * *", timeZone: "UTC", probe: FEED });
    expect(made).toContain("Feed watch");
    expect(made).not.toContain('"isError"');
    expect(made).not.toContain("/api/ping/");
    expect(made).not.toContain(jobs.at(-1)!.token as string);

    const listed = await mcp("list_jobs");
    expect(listed).toContain("News feed");
    expect(listed).not.toContain("/api/ping/");
    expect(listed).not.toContain(PROBE_TOKEN);

  });

  it("MCP results never carry a plain job's link either: the owner fetches it in the web app (regression guard)", async () => {
    const made = await mcp("create_job", { name: "Plain job", periodMinutes: 60 });
    expect(made).toContain("Plain job");
    expect(made).not.toContain("/api/ping/");
    expect(made).not.toContain(jobs.at(-1)!.token as string);
    const listed = await mcp("list_jobs");
    expect(listed).toContain("Nightly backup");
    expect(listed).not.toContain(PLAIN_TOKEN);
  });
});

// ---------- Part 2: the link of a probe job records nothing ----------
describe("Part 2: a ping on a probe job's link is refused and records nothing", () => {
  const snapshot = () => { const j = jobs.find((r) => r.id === "probe-1")!; return { lastPingAt: j.lastPingAt, lastPingKind: j.lastPingKind, pausedUntil: j.pausedUntil, status: j.status }; };
  const cases: [string, () => Promise<Response>][] = [
    ["ping", () => PING(new Request(`https://spooky.example/api/ping/${PROBE_TOKEN}`), { params: Promise.resolve({ token: PROBE_TOKEN }) })],
    ["/fail", () => PING_SUFFIX(new Request(`https://spooky.example/api/ping/${PROBE_TOKEN}/fail`), { params: Promise.resolve({ token: PROBE_TOKEN, suffix: "fail" }) })],
    ["/<exit code>", () => PING_SUFFIX(new Request(`https://spooky.example/api/ping/${PROBE_TOKEN}/2`), { params: Promise.resolve({ token: PROBE_TOKEN, suffix: "2" }) })],
    ["/pause", () => PING_SUFFIX(new Request(`https://spooky.example/api/ping/${PROBE_TOKEN}/pause?until=${new Date(Date.now() + 86_400_000).toISOString()}`), { params: Promise.resolve({ token: PROBE_TOKEN, suffix: "pause" }) })],
  ];
  for (const [label, call] of cases) {
    it(`${label} on a probe job answers 409 spooky_runs_this_check and leaves the job and ping table unchanged`, async () => {
      const before = snapshot();
      const res = await call();
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, reason: "spooky_runs_this_check", message: "Spooky runs this check itself; it takes no check-ins." });
      expect(snapshot()).toEqual(before);
      expect(pings).toEqual([]);
      expect(jobWrites).toBe(0);
    });
  }

  it("an unknown token keeps its 200 ok: false answer", async () => {
    const res = await PING(new Request("https://spooky.example/api/ping/tok_nobody"), { params: Promise.resolve({ token: "tok_nobody" }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, reason: "unknown" });
  });

  it("a plain job's link still records its ping", async () => {
    const res = await PING(new Request(`https://spooky.example/api/ping/${PLAIN_TOKEN}`), { params: Promise.resolve({ token: PLAIN_TOKEN }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(pings).toHaveLength(1);
  });

  it("runDueProbes still records its own verdict on a probe job", async () => {
    vi.mocked(pinnedGet).mockResolvedValue({ status: 200, body: `<rss><channel><item><pubDate>${new Date(NOW - 3_600_000).toUTCString()}</pubDate></item></channel></rss>`, capped: false } as never);
    jobs = [jobs[0]];
    expect(await runDueProbes(NOW + 60_000)).toMatchObject({ ran: 1, ok: 1, failed: 0 });
    expect(pings).toHaveLength(1);
    expect(pings[0]).toMatchObject({ jobId: "probe-1", kind: "ok" });
    expect(jobs[0].lastPingAt).toEqual(new Date(NOW + 60_000));
  });
});

// ---------- Round 2: the /stats ending of a probe job's link records nothing ----------
describe("Round 2: a stats POST on a probe job's link is refused and records nothing", () => {
  const statsPost = (token: string) => STATS(
    new Request(`https://spooky.example/api/ping/${token}/stats`, { method: "POST", body: JSON.stringify({ main: { name: "signups", value: 12 } }) }),
    { params: Promise.resolve({ token }) },
  );

  it("/stats on a probe job answers 409 spooky_runs_this_check and inserts no daily number", async () => {
    const res = await statsPost(PROBE_TOKEN);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, reason: "spooky_runs_this_check", message: "Spooky runs this check itself; it takes no check-ins." });
    expect(stats).toEqual([]);
    expect(pings).toEqual([]);
    expect(jobWrites).toBe(0);
  });

  it("/stats on a retired probe job answers 409 spooky_runs_this_check and inserts no daily number", async () => {
    jobs.find((r) => r.id === "probe-1")!.status = "retired";
    const res = await statsPost(PROBE_TOKEN);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, reason: "spooky_runs_this_check", message: "Spooky runs this check itself; it takes no check-ins." });
    expect(stats).toEqual([]);
  });

  it("/stats on a retired plain job still answers unknown and inserts nothing (regression guard)", async () => {
    jobs.find((r) => r.id === "plain-1")!.status = "retired";
    const res = await statsPost(PLAIN_TOKEN);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: "unknown" });
    expect(stats).toEqual([]);
  });

  it("/stats on a plain job still records its daily number (regression guard)", async () => {
    const res = await statsPost(PLAIN_TOKEN);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true });
    expect(stats).toHaveLength(1);
    expect(stats[0]).toMatchObject({ jobId: "plain-1", mainName: "signups", mainValue: 12 });
  });

  it("/stats on an unknown token keeps its 200 ok: false unknown answer (regression guard)", async () => {
    const res = await statsPost("tok_nobody");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: "unknown" });
    expect(stats).toEqual([]);
  });
});
