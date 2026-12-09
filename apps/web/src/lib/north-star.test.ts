import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("@/db", async (original) => ({
  ...await original<typeof import("@/db")>(),
  getDb: vi.fn(),
}));

import { isWorkingChannel, loadNorthStar, parseIds, recordNorthStarDaily, tallyNorthStar } from "./north-star";

const NOW = Date.parse("2026-12-01T20:00:00.000Z");
const PACIFIC_235959 = Date.parse("2026-12-02T07:59:59.000Z");
const DAY = 24 * 60 * 60 * 1_000;
const PACIFIC_DAY = "2026-12-01";

const dbState = {
  clockMs: NOW,
  heartbeatRows: [] as { detail: string | null }[],
  claimRows: [] as { name: string }[],
  existingEventRows: [] as { id: string }[],
  eventRows: [] as { id: string }[],
  selectError: null as Error | null,
  whereClauses: [] as unknown[],
};

const app = (userId: string, name: string, source: "job" | "node" = "job", status: string | null = "up") => ({
  userId,
  name,
  source,
  status: source === "job" ? status : null,
});

const channel = (userId: string, project: string | null = null, overrides: Record<string, unknown> = {}) => ({
  userId,
  project,
  enabled: true,
  lastError: null,
  lastOkAt: new Date(NOW - DAY),
  ...overrides,
});

const emptyInput = () => ({ apps: [] as ReturnType<typeof app>[], channels: [] as ReturnType<typeof channel>[], sentAlerts: [] as { userId: string; sentAt: Date; error: string | null }[] });

function sqlText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  const own = Array.isArray(part.value) && part.value.every((item) => typeof item === "string") ? part.value.join("") : "";
  return own + (part.queryChunks ?? []).map(sqlText).join("");
}

function sqlParams(value: unknown): unknown[] {
  if (value === null || typeof value !== "object") return value === undefined ? [] : [value];
  if (value instanceof Date) return [value];
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(part.queryChunks)) return part.queryChunks.flatMap(sqlParams);
  return "value" in part && !Array.isArray(part.value) ? [part.value] : [];
}

function emptyQuery() {
  let query: Record<PropertyKey, unknown>;
  query = new Proxy({}, {
    get: (_target, property) => property === "then"
      ? (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => (
          dbState.selectError ? Promise.reject(dbState.selectError) : Promise.resolve([])
        ).then(resolve, reject)
      : property === "where"
        ? (clause: unknown) => {
            dbState.whereClauses.push(clause);
            return query;
          }
        : () => query,
  });
  return query;
}

function execute(statement: unknown) {
  const text = sqlText(statement).replace(/\s+/g, " ").trim().toLowerCase();
  if (text.startsWith("select now() as now")) return Promise.resolve({ rows: [{ now: new Date(dbState.clockMs) }] });
  if (text.startsWith("select 1 from events")) return Promise.resolve({ rows: dbState.existingEventRows });
  if (text.startsWith("select detail from system_heartbeats")) return Promise.resolve({ rows: dbState.heartbeatRows });
  if (text.startsWith("insert into system_heartbeats")) return Promise.resolve({ rows: dbState.claimRows });
  if (text.startsWith("with") && text.includes("insert into events")) return Promise.resolve({ rows: dbState.eventRows });
  if (text.startsWith("insert into events")) return Promise.resolve({ rows: dbState.eventRows });
  return Promise.resolve({ rows: [] });
}

function controlledLoad() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function heartbeatFake(startMs = NOW) {
  type Heartbeat = { detail: string; lastRunAt: number; lastOk: boolean };
  const loads: ReturnType<typeof controlledLoad>[] = [];
  const claims: string[] = [];
  const events: { id: string; day: string }[] = [];
  const heartbeats = new Map<string, Heartbeat>();
  let clockMs = startMs;
  let selectCount = 0;

  const fakeExecute = vi.fn(async (statement: unknown) => {
    const text = sqlText(statement).replace(/\s+/g, " ").trim().toLowerCase();
    const params = sqlParams(statement);
    const day = params.find((param): param is string => typeof param === "string" && /^\d{4}-\d{2}-\d{2}$/.test(param));
    const token = params.find((param): param is string => typeof param === "string" && /^\d{4}-\d{2}-\d{2}:[0-9a-f-]{36}$/i.test(param));
    const heartbeatName = params.find((param): param is string => typeof param === "string" && /^north_star:\d{4}-\d{2}-\d{2}$/.test(param)) ?? "north_star";
    const heartbeat = heartbeats.get(heartbeatName) ?? null;

    if (text.startsWith("select now() as now")) {
      return { rows: [{ now: new Date(clockMs) }] };
    }
    if (text.startsWith("select 1 from events")) {
      return { rows: events.filter((event) => event.day === day).slice(0, 1) };
    }
    if (text.startsWith("select detail from system_heartbeats")) {
      return { rows: heartbeat ? [{ detail: heartbeat.detail }] : [] };
    }
    if (text.startsWith("insert into system_heartbeats")) {
      if (!day || !token) throw new Error("claim is missing its day or token parameter");
      const staleFailedClaim = heartbeat?.lastOk === false && heartbeat.lastRunAt < clockMs - 10 * 60 * 1_000;
      const differentDay = heartbeat === null || heartbeat.detail.split(":", 1)[0] !== day;
      if (differentDay || staleFailedClaim) {
        heartbeats.set(heartbeatName, { detail: token, lastRunAt: clockMs, lastOk: false });
        claims.push(token);
        return { rows: [{ name: heartbeatName }] };
      }
      return { rows: [] };
    }
    if (text.startsWith("with") && text.includes("insert into events")) {
      if (!day || !token) throw new Error("finish is missing its day or token parameter");
      if (heartbeat?.detail !== token || heartbeat.lastOk) return { rows: [] };
      heartbeats.set(heartbeatName, { ...heartbeat, lastRunAt: clockMs, lastOk: true });
      if (events.some((event) => event.day === day)) return { rows: [] };
      const event = { id: `event-${events.length + 1}`, day };
      events.push(event);
      return { rows: [event] };
    }
    if (text.startsWith("update system_heartbeats")) {
      if (!token) throw new Error("release is missing its token parameter");
      if (heartbeat?.detail !== token) return { rows: [] };
      if (text.includes("last_run_at = to_timestamp(0)")) {
        if (!heartbeat.lastOk) heartbeats.set(heartbeatName, { ...heartbeat, lastRunAt: 0 });
      } else {
        const previousDetail = params.find((param) => param !== token);
        heartbeats.set(heartbeatName, { ...heartbeat, detail: typeof previousDetail === "string" ? previousDetail : "" });
      }
      return { rows: [] };
    }
    throw new Error(`unrecognized SQL: ${text}`);
  });

  const fakeDb = {
    select: vi.fn(() => {
      const load = loads[Math.floor(selectCount / 4)];
      selectCount += 1;
      if (!load) throw new Error("loadNorthStar ran without a controlled load");
      let query: Record<PropertyKey, unknown>;
      query = new Proxy({}, {
        get: (_target, property) => property === "then"
          ? (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => load.promise.then(() => []).then(resolve, reject)
          : () => query,
      });
      return query;
    }),
    insert: vi.fn(),
    execute: fakeExecute,
  };

  return {
    db: fakeDb,
    claims,
    events,
    get heartbeat() { return heartbeats.values().next().value ?? null; },
    holdLoad() {
      const load = controlledLoad();
      loads.push(load);
      return load;
    },
    advance(ms: number) { clockMs += ms; },
  };
}

let db: {
  select: ReturnType<typeof vi.fn>;
  insert: ReturnType<typeof vi.fn>;
  execute: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  dbState.clockMs = NOW;
  dbState.heartbeatRows = [];
  dbState.claimRows = [];
  dbState.existingEventRows = [];
  dbState.eventRows = [];
  dbState.selectError = null;
  dbState.whereClauses = [];
  db = {
    select: vi.fn(() => emptyQuery()),
    insert: vi.fn(() => emptyQuery()),
    execute: vi.fn(execute),
  };
  vi.mocked(getDb).mockReturnValue(db as never);
});

describe("tallyNorthStar", () => {
  it("counts the same app from a job and a Vercel node once", () => {
    const input = emptyInput();
    input.apps.push(app("outside", " My App "), app("outside", "my app", "node"));
    input.channels.push(channel("outside"));

    expect(tallyNorthStar(input, new Set(), new Set()).prod.outside).toEqual({ watched: 1, working: 1, accounts: 1 });
  });

  it("does not count paused or retired jobs as watched apps", () => {
    const input = emptyInput();
    input.apps.push(
      app("outside", "Active"),
      app("outside", "Paused", "job", "paused"),
      app("outside", "Retired", "job", "retired"),
    );
    input.channels.push(channel("outside"));

    expect(tallyNorthStar(input, new Set(), new Set()).prod.outside).toEqual({ watched: 1, working: 1, accounts: 1 });
  });

  it("applies project-scoped channels only to their project and null-project channels to every app", () => {
    const input = emptyInput();
    input.apps.push(
      app("scoped", "Alpha"),
      app("scoped", "Beta"),
      app("global", "Gamma"),
      app("global", "Delta"),
    );
    input.channels.push(channel("scoped", " alpha "), channel("global"));

    const tally = tallyNorthStar(input, new Set(), new Set());
    expect(tally.prod.outside).toEqual({ watched: 4, working: 3, accounts: 2 });
  });

  it("rejects errored, disabled, and stale channels with the loader predicate", () => {
    const channels = [
      channel("working"),
      channel("errored", null, { lastError: "delivery failed" }),
      channel("disabled", null, { enabled: false }),
      channel("stale", null, { lastOkAt: new Date(NOW - 30 * DAY - 1) }),
    ];
    const workingChannels = channels.filter((row) => isWorkingChannel(row, NOW));
    expect(workingChannels.map((row) => row.userId)).toEqual(["working"]);

    const input = emptyInput();
    input.apps.push(...channels.map((row) => app(row.userId, `${row.userId} app`)));
    input.channels.push(...workingChannels);
    expect(tallyNorthStar(input, new Set(), new Set()).prod.outside).toEqual({ watched: 4, working: 1, accounts: 1 });
  });

  it("includes a channel delivered exactly 30 days ago", () => {
    expect(isWorkingChannel(channel("cutoff", null, { lastOkAt: new Date(NOW - 30 * DAY) }), NOW)).toBe(true);
  });

  it("lets a successful sent alert cover every app but ignores an alert with an error", () => {
    const input = emptyInput();
    input.apps.push(app("delivered", "One"), app("delivered", "Two"), app("failed", "Three"));
    input.sentAlerts.push(
      { userId: "delivered", sentAt: new Date(NOW - DAY), error: null },
      { userId: "failed", sentAt: new Date(NOW - DAY), error: "SMTP rejected" },
    );

    expect(tallyNorthStar(input, new Set(), new Set()).prod.outside).toEqual({ watched: 3, working: 2, accounts: 1 });
  });

  it("splits ours and outside across dev and prod, including an id in both sets", () => {
    const input = emptyInput();
    for (const userId of ["ours-prod", "outside-prod", "ours-dev", "outside-dev"]) {
      input.apps.push(app(userId, `${userId} app`));
      input.channels.push(channel(userId));
    }

    const tally = tallyNorthStar(input, new Set(["ours-prod", "ours-dev"]), new Set(["ours-dev", "outside-dev"]));
    const one = { watched: 1, working: 1, accounts: 1 };
    expect(tally).toEqual({
      prod: { ours: one, outside: one },
      dev: { ours: one, outside: one },
    });
  });
});

describe("parseIds", () => {
  it("handles empty values, spaces, and trailing commas", () => {
    expect(parseIds(undefined)).toEqual(new Set());
    expect(parseIds("  ")).toEqual(new Set());
    expect(parseIds(" ours-1, outside-2 ,ours-1, ")).toEqual(new Set(["ours-1", "outside-2"]));
  });
});

describe("loadNorthStar", () => {
  it("uses fixed elapsed-time bounds across DST that agree with the channel predicate", async () => {
    const dstNow = Date.parse("2026-11-02T10:00:00.000Z");
    await loadNorthStar(dstNow);

    const windows = dbState.whereClauses.slice(1);
    expect(windows).toHaveLength(3);
    for (const [index, window] of windows.entries()) {
      const span = index === 0 ? 7 * DAY : 30 * DAY;
      expect(sqlText(window)).not.toMatch(/now\(\)/i);
      const [lowerBound, upperBound] = sqlParams(window).filter((param) => param instanceof Date);
      expect([lowerBound, upperBound]).toEqual([
        new Date(dstNow - span),
        new Date(dstNow),
      ]);
      expect([
        dstNow - span,
        dstNow - span - 1_000,
        dstNow,
        dstNow + 1_000,
      ].map((rowMs) => rowMs >= lowerBound.getTime() && rowMs <= upperBound.getTime())).toEqual([
        true,
        false,
        true,
        false,
      ]);
    }

    const cutoff = dstNow - 30 * DAY;
    const rows = [
      channel("at-cutoff", null, { lastOkAt: new Date(cutoff) }),
      channel("past-cutoff", null, { lastOkAt: new Date(cutoff - 1_000) }),
      channel("at-upper-bound", null, { lastOkAt: new Date(dstNow) }),
      channel("past-upper-bound", null, { lastOkAt: new Date(dstNow + 1_000) }),
    ];
    const [lowerBound, upperBound] = sqlParams(windows[1]).filter((param) => param instanceof Date);
    expect(rows.map((row) => row.lastOkAt >= lowerBound && row.lastOkAt <= upperBound)).toEqual([true, false, true, false]);
    expect(rows.map((row) => isWorkingChannel(row, dstNow))).toEqual([true, false, true, false]);
  });
});

describe("recordNorthStarDaily", () => {
  it("claims and records when today's heartbeat exists without an event", async () => {
    dbState.heartbeatRows = [{ detail: PACIFIC_DAY }];
    dbState.claimRows = [{ name: "north_star" }];
    dbState.eventRows = [{ id: "event-1" }];

    await expect(recordNorthStarDaily(NOW)).resolves.not.toBeNull();
    expect(db.select).toHaveBeenCalled();
    expect(db.execute.mock.calls.map(([statement]) => sqlText(statement))).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/insert\s+into\s+system_heartbeats/i),
        expect.stringMatching(/insert\s+into\s+events/i),
      ]),
    );
  });

  it("skips the claim, tally, and event insert when today's event exists", async () => {
    dbState.existingEventRows = [{ id: "event-1" }];

    await expect(recordNorthStarDaily(NOW)).resolves.toBeNull();
    expect(db.select).not.toHaveBeenCalled();
    const statements = db.execute.mock.calls.map(([statement]) => sqlText(statement));
    expect(statements).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/insert\s+into\s+system_heartbeats/i),
    ]));
    expect(statements).not.toEqual(expect.arrayContaining([
      expect.stringMatching(/insert\s+into\s+events/i),
    ]));
  });

  it("skips the tally and event insert when another caller owns today's claim", async () => {
    dbState.heartbeatRows = [{ detail: "2026-11-30" }];

    await expect(recordNorthStarDaily(NOW)).resolves.toBeNull();
    expect(db.select).not.toHaveBeenCalled();
    expect(db.execute.mock.calls.map(([statement]) => sqlText(statement))).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/insert\s+into\s+events/i)]),
    );
  });

  it("claims the Pacific day atomically", async () => {
    dbState.claimRows = [{ name: "north_star" }];
    dbState.eventRows = [{ id: "event-1" }];

    await recordNorthStarDaily(NOW);

    const claim = db.execute.mock.calls.map(([statement]) => statement)
      .find((statement) => /insert\s+into\s+system_heartbeats/i.test(sqlText(statement)));
    expect(claim).toBeDefined();
    expect(sqlText(claim)).toMatch(/on\s+conflict/i);
    expect(sqlText(claim)).toMatch(/is\s+distinct\s+from/i);
    expect(sqlText(claim)).toMatch(/last_ok\s*=\s*false/i);
    expect(sqlText(claim)).not.toMatch(/now\(\)/i);
    expect(sqlParams(claim).filter((param) => param instanceof Date)).toEqual([
      new Date(NOW),
      new Date(NOW - 10 * 60 * 1_000),
    ]);
    expect(sqlParams(claim)).toContain(PACIFIC_DAY);
  });

  it("fences an expired claimant after a takeover and records exactly once", async () => {
    const fake = heartbeatFake();
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    const loadA = fake.holdLoad();
    const runA = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(1));

    fake.advance(11 * 60 * 1_000);
    const loadB = fake.holdLoad();
    const runB = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(2));

    loadA.resolve();
    await expect(runA).resolves.toBeNull();
    loadB.resolve();
    await expect(runB).resolves.not.toBeNull();
    expect(fake.events.filter((event) => event.day === PACIFIC_DAY)).toHaveLength(1);
  });

  it("keeps overlapping claims for consecutive Pacific days independent", async () => {
    const beforeMidnight = Date.parse("2026-12-02T07:59:00.000Z");
    const afterMidnight = Date.parse("2026-12-02T08:01:00.000Z");
    const fake = heartbeatFake(beforeMidnight);
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    const loadA = fake.holdLoad();
    const runA = recordNorthStarDaily(beforeMidnight);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(1));

    fake.advance(afterMidnight - beforeMidnight);
    const loadB = fake.holdLoad();
    const runB = recordNorthStarDaily(afterMidnight);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(2));

    loadA.resolve();
    await expect(runA).resolves.not.toBeNull();
    loadB.resolve();
    await expect(runB).resolves.not.toBeNull();
    expect(fake.events.filter((event) => event.day === "2026-12-01")).toHaveLength(1);
    expect(fake.events.filter((event) => event.day === "2026-12-02")).toHaveLength(1);
  });

  it("expires a failed claim without restoring an earlier heartbeat detail", async () => {
    const fake = heartbeatFake();
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    const loadA = fake.holdLoad();
    const error = new Error("tally failed");
    const runA = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(1));
    const tokenA = fake.claims[0];

    loadA.reject(error);
    await expect(runA).rejects.toBe(error);
    expect(fake.heartbeat).toEqual({ detail: tokenA, lastRunAt: 0, lastOk: false });

    const loadB = fake.holdLoad();
    const runB = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(2));
    loadB.resolve();
    await expect(runB).resolves.not.toBeNull();
    expect(fake.events.filter((event) => event.day === PACIFIC_DAY)).toHaveLength(1);
  });

  it("does not release a later claimant's token when the expired caller errors", async () => {
    const fake = heartbeatFake();
    vi.mocked(getDb).mockReturnValue(fake.db as never);
    const loadA = fake.holdLoad();
    const error = new Error("tally failed");
    const runA = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(1));

    fake.advance(11 * 60 * 1_000);
    const loadB = fake.holdLoad();
    const runB = recordNorthStarDaily(NOW);
    await vi.waitFor(() => expect(fake.claims).toHaveLength(2));
    const tokenB = fake.claims[1];

    loadA.reject(error);
    await expect(runA).rejects.toBe(error);
    expect(fake.heartbeat).toEqual({ detail: tokenB, lastRunAt: NOW + 11 * 60 * 1_000, lastOk: false });

    loadB.resolve();
    await expect(runB).resolves.not.toBeNull();
    expect(fake.events.filter((event) => event.day === PACIFIC_DAY)).toHaveLength(1);
  });

  it("inserts one event and marks the heartbeat successful", async () => {
    dbState.clockMs = PACIFIC_235959;
    dbState.claimRows = [{ name: "north_star" }];
    dbState.eventRows = [{ id: "event-1" }];

    await expect(recordNorthStarDaily(0)).resolves.toEqual({
      prod: {
        ours: { watched: 0, working: 0, accounts: 0 },
        outside: { watched: 0, working: 0, accounts: 0 },
      },
      dev: {
        ours: { watched: 0, working: 0, accounts: 0 },
        outside: { watched: 0, working: 0, accounts: 0 },
      },
    });
    const statements = db.execute.mock.calls.map(([statement]) => statement);
    const statementText = statements.map(sqlText);
    expect(statementText.filter((text) => /insert\s+into\s+events/i.test(text))).toHaveLength(1);
    expect(statementText).toEqual(expect.arrayContaining([
      expect.stringMatching(/update\s+system_heartbeats[\s\S]*last_ok\s*=\s*true/i),
    ]));
    expect(statementText[0]).toMatch(/^select now\(\) as now$/i);
    expect(statementText.slice(1).join("\n")).not.toMatch(/now\(\)/i);
    expect(statements.flatMap(sqlParams).filter((param) => param instanceof Date)).toEqual([
      new Date(PACIFIC_235959),
      new Date(PACIFIC_235959 - 10 * 60 * 1_000),
      new Date(PACIFIC_235959),
    ]);
  });
});
