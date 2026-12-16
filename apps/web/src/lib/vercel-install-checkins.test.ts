import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { getDb } from "@/db";

const mock = vi.hoisted(() => ({ listProjects: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("@/lib/providers/vercel", () => ({ listProjects: mock.listProjects }));
vi.mock("./pager", () => ({ pagerEnabled: vi.fn(), pageGithub: vi.fn() }));
vi.mock("./alerts/channels", () => ({ matchesProject: (a: string, b: string) => a === b, deliverToAll: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));

import { appendAudit } from "@/lib/audit";
import { MAX_INSTALL_CRONS, installCronRef, parseInstallCronRef, watchInstalledCrons } from "./vercel-install-checkins";

// A fake table with the real unique key on (user_id, external_ref): a second insert with the same key returns no row.
let rows: Record<string, unknown>[] = [];
let inserts = 0;
function fakeDb() {
  return {
    insert: () => ({ values: (v: Record<string, unknown>) => {
      const run = async (keyed: boolean) => {
        await Promise.resolve();
        if (keyed && rows.some((r) => r.userId === v.userId && r.externalRef === v.externalRef)) return [];
        const row = { id: `job-${rows.length + 1}`, source: "manual", status: "new", lastPingAt: null, lastPingKind: null, lastNote: null, missCount: 0, pausedUntil: null, evidenceState: null, path: null, updatedAt: v.createdAt, ...v };
        rows.push(row);
        inserts++;
        return [row];
      };
      return { returning: () => run(false), onConflictDoNothing: () => ({ returning: () => run(true) }) };
    } }),
    update: () => ({ set: (patch: Record<string, unknown>) => ({ where: (condition: never) => ({ returning: async () => {
      const params = new PgDialect().sqlToQuery(condition).params;
      const row = rows.find((r) => params.includes(r.id));
      if (!row) return [];
      Object.assign(row, patch);
      return [row];
    } }) }) }),
    select: () => ({ from: () => ({ where: (condition: never) => {
      const params = new PgDialect().sqlToQuery(condition).params;
      const found = rows.filter((r) => params.includes(r.externalRef) || params.includes(r.vercelConnectionId));
      return { limit: async () => found.slice(0, 1), then: (resolve: (value: typeof found) => void) => Promise.resolve(found).then(resolve) };
    } }) }),
  };
}

const TWO_CRONS = { projects: [{ id: "prj_1", name: "site", schedules: [
  { path: "/api/one", schedule: "0 1 * * *", timeZone: null },
  { path: "/api/two", schedule: "*/30 * * * *", timeZone: null },
], schedulesKnown: true }], truncated: false, schedulesRefused: false, schedulesRead: true };
const input = { userId: "u1", connectionId: "connection-1", token: "opaque-install-token", teamId: "team_1", installationUserId: "v1" };

describe("Vercel install check-ins", () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    rows = [];
    inserts = 0;
    vi.clearAllMocks();
    vi.mocked(getDb).mockReturnValue(fakeDb() as never);
    mock.listProjects.mockResolvedValue(TWO_CRONS);
  });

  it("a sample install with 2 crons creates exactly 2 watched check-ins and returns 2 snippets", async () => {
    const watched = await watchInstalledCrons(input);
    expect(inserts).toBe(2);
    expect(rows.map((r) => [r.name, r.schedule, r.timeZone, r.externalRef, r.vercelConnectionId])).toEqual([
      ["site /api/one", "0 1 * * *", "UTC", installCronRef("prj_1", "/api/one"), "connection-1"],
      ["site /api/two", "*/30 * * * *", "UTC", installCronRef("prj_1", "/api/two"), "connection-1"],
    ]);
    expect(rows.every((r) => r.nextDueAt instanceof Date)).toBe(true);
    expect(watched.crons.map((w) => w.snippet)).toHaveLength(2);
    expect(watched.incomplete).toBe(false);
    expect(new Set(watched.crons.map((w) => w.envName)).size).toBe(2);
    expect(appendAudit).toHaveBeenCalledTimes(2);
    // The reader is scoped to the installed team.
    expect(mock.listProjects).toHaveBeenCalledWith("opaque-install-token", expect.objectContaining({ kind: "team", id: "team_1" }));
  });

  it("saves the Vercel project id and path on each job when the first-run flow is on: that pair is the watched cron's identity", async () => {
    await watchInstalledCrons({ ...input, identity: true });
    expect(rows.map((r) => [r.vercelProjectId, r.path])).toEqual([["prj_1", "/api/one"], ["prj_1", "/api/two"]]);
  });

  it("is master's flow without it: the same jobs, no project id or path on them", async () => {
    await watchInstalledCrons(input);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.vercelProjectId == null && r.path == null)).toBe(true);
  });

  it("a second install run creates 0 new check-ins", async () => {
    await watchInstalledCrons(input);
    const again = await watchInstalledCrons(input);
    expect(inserts).toBe(2);
    expect(again.crons).toHaveLength(2);
    expect(appendAudit).toHaveBeenCalledTimes(2);
  });

  it("assigns existing check-ins to the connection used by a reinstall", async () => {
    await watchInstalledCrons(input);
    await watchInstalledCrons({ ...input, connectionId: "connection-2" });
    expect(inserts).toBe(2);
    expect(rows.map((r) => r.vercelConnectionId)).toEqual(["connection-2", "connection-2"]);
    expect(appendAudit).toHaveBeenCalledTimes(4);
  });

  it("keeps a person's pause on reinstall", async () => {
    await watchInstalledCrons(input);
    rows[0].status = "paused";
    await watchInstalledCrons({ ...input, connectionId: "connection-2" });
    expect(rows[0]).toMatchObject({ status: "paused", vercelConnectionId: "connection-2" });
    expect(appendAudit).toHaveBeenCalledTimes(4);
  });

  it("leaves a removed cron unchanged after a complete read", async () => {
    await watchInstalledCrons(input);
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, projects: [{ ...TWO_CRONS.projects[0], schedules: [TWO_CRONS.projects[0].schedules[0]] }] });
    await watchInstalledCrons(input);
    expect(rows[1]).toMatchObject({ status: "new" });
    expect(appendAudit).toHaveBeenCalledTimes(2);
  });

  it("keeps missing crons and human-paused jobs unchanged after an incomplete read", async () => {
    await watchInstalledCrons(input);
    rows[0].status = "paused";
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, truncated: true, projects: [{ ...TWO_CRONS.projects[0], schedules: [] }] });
    await watchInstalledCrons(input);
    expect(rows.map((r) => r.status)).toEqual(["paused", "new"]);
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, projects: [{ ...TWO_CRONS.projects[0], schedules: [] }] });
    await watchInstalledCrons(input);
    expect(rows.map((r) => r.status)).toEqual(["paused", "new"]);
  });

  it("leaves old crons unchanged after a complete empty project list", async () => {
    await watchInstalledCrons(input);
    mock.listProjects.mockResolvedValue({ projects: [], truncated: false, schedulesRefused: false, schedulesRead: false });
    const result = await watchInstalledCrons(input);
    expect(result.incomplete).toBe(false);
    expect(rows.every((r) => r.status === "new")).toBe(true);
  });

  it("two install runs at once still make exactly 2", async () => {
    await Promise.all([watchInstalledCrons(input), watchInstalledCrons(input)]);
    expect(inserts).toBe(2);
  });

  it("never puts the private check-in link or the install token in a snippet", async () => {
    const watched = await watchInstalledCrons(input);
    const tokens = rows.map((r) => String(r.token));
    for (const w of watched.crons) {
      expect(w.snippet).toMatch(/^await fetch\(process\.env\.SPOOKY_CHECKIN_URL_[0-9A-F]{12}!, \{ method: "POST" \}\);$/);
      for (const t of [...tokens, "opaque-install-token", "/api/ping/"]) expect(w.snippet).not.toContain(t);
    }
  });

  it("reads a key back to its project and path", () => {
    expect(parseInstallCronRef(installCronRef("prj_1", "/api/a:b"))).toEqual({ projectId: "prj_1", path: "/api/a:b" });
    expect(parseInstallCronRef("prj_1:/api/one:x")).toBeNull();
    expect(parseInstallCronRef(null)).toBeNull();
  });

  it.each([
    { truncated: true, schedulesRefused: false, schedulesKnown: true },
    { truncated: false, schedulesRefused: true, schedulesKnown: true },
    { truncated: false, schedulesRefused: false, schedulesKnown: false },
  ])("marks a partial project or schedule read incomplete: %o", async (flags) => {
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, ...flags, projects: [{ ...TWO_CRONS.projects[0], schedulesKnown: flags.schedulesKnown }] });
    const watched = await watchInstalledCrons(input);
    expect(watched).toMatchObject({ incomplete: true, capped: false });
    expect(watched.crons).toHaveLength(2);
  });

  it("marks a failed project read incomplete", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mock.listProjects.mockRejectedValue(new Error("private provider detail"));
    expect(await watchInstalledCrons(input)).toEqual({ crons: [], incomplete: true, capped: false });
    expect(log).toHaveBeenCalledWith("[vercel install] project_read_failed", "connection-1");
  });

  it("creates check-ins from earlier pages after a later projects page fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, truncated: true, projectsPageFailed: true });
    const watched = await watchInstalledCrons(input);
    expect(watched).toMatchObject({ incomplete: true, capped: false });
    expect(watched.crons.map((cron) => cron.path)).toEqual(["/api/one", "/api/two"]);
    expect(rows.map((row) => row.externalRef)).toEqual([installCronRef("prj_1", "/api/one"), installCronRef("prj_1", "/api/two")]);
    expect(log).toHaveBeenCalledWith("[vercel install] project_read_failed", "connection-1");
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("creates at most 500 check-ins and reports the safety cap", async () => {
    expect(MAX_INSTALL_CRONS).toBe(500);
    mock.listProjects.mockResolvedValue({ ...TWO_CRONS, projects: [{ id: "prj_1", name: "site", schedulesKnown: true, schedules: Array.from({ length: MAX_INSTALL_CRONS + 1 }, (_, n) => ({ path: `/api/${n}`, schedule: "0 1 * * *", timeZone: null })) }] });
    const watched = await watchInstalledCrons(input);
    expect(inserts).toBe(MAX_INSTALL_CRONS);
    expect(watched).toMatchObject({ incomplete: false, capped: true });
    expect(watched.crons).toHaveLength(MAX_INSTALL_CRONS);
  });
});

describe("two schedules on one install path", () => {
  const ONE_PATH = { projects: [{ id: "prj_1", name: "site", schedules: [
    { path: "/api/one", schedule: "0 9 * * *", timeZone: null },
    { path: "/api/one", schedule: "0 15 * * *", timeZone: null },
  ], schedulesKnown: true }], truncated: false, schedulesRefused: false, schedulesRead: true };
  beforeEach(() => { rows = []; inserts = 0; vi.clearAllMocks(); vi.mocked(getDb).mockReturnValue(fakeDb() as never); vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-15T10:00:00Z") }); });
  afterEach(() => vi.useRealTimers());

  it("makes one job that watches both, due at the earlier next run", async () => {
    mock.listProjects.mockResolvedValue(ONE_PATH);
    const watched = await watchInstalledCrons(input);
    expect(inserts).toBe(1);
    expect(watched.crons).toHaveLength(1);
    expect(rows[0]).toMatchObject({ schedule: "0 15 * * *\n0 9 * * *", periodMinutes: 1440 });
    expect((rows[0].nextDueAt as Date).toISOString()).toBe("2026-12-15T15:00:00.000Z");
    await watchInstalledCrons(input);
    expect(inserts).toBe(1);
  });

  it("an older job that kept only the first schedule is brought up to both", async () => {
    mock.listProjects.mockResolvedValue({ projects: [{ ...ONE_PATH.projects[0], schedules: [ONE_PATH.projects[0].schedules[0]] }], truncated: false, schedulesRefused: false, schedulesRead: true });
    await watchInstalledCrons(input);
    expect(rows[0].schedule).toBe("0 9 * * *");
    mock.listProjects.mockResolvedValue(ONE_PATH);
    await watchInstalledCrons(input);
    expect(inserts).toBe(1);
    expect(rows[0].schedule).toBe("0 15 * * *\n0 9 * * *");
    expect((rows[0].nextDueAt as Date).toISOString()).toBe("2026-12-15T15:00:00.000Z");
  });

  it("two identical crons are one schedule, stored as the plain cron", async () => {
    mock.listProjects.mockResolvedValue({ ...ONE_PATH, projects: [{ ...ONE_PATH.projects[0], schedules: [ONE_PATH.projects[0].schedules[0], ONE_PATH.projects[0].schedules[0]] }] });
    await watchInstalledCrons(input);
    expect(rows[0].schedule).toBe("0 9 * * *");
  });
});

describe("install review round: grace, upgrade and edge cases", () => {
  const proj = (schedules: Record<string, unknown>[]) => ({ projects: [{ id: "prj_1", name: "site", schedules, schedulesKnown: true }], truncated: false, schedulesRefused: false, schedulesRead: true });
  beforeEach(() => { rows = []; inserts = 0; vi.clearAllMocks(); vi.mocked(getDb).mockReturnValue(fakeDb() as never); vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-15T10:00:00Z") }); });
  afterEach(() => vi.useRealTimers());

  it("an hourly path with jitter 9 gets the default grace plus 9", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 9 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 15 });
  });
  it("a path with no jitter keeps exactly master's grace", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 6 });
  });
  it("two schedules take the tightest period and the largest jitter", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 9 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 15 });
  });
  it("a daily job that gains an hourly schedule gets the new period and grace", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 1440, graceMinutes: 60 });
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    // The 60 it had was the daily default, so it gets the hourly default (6), not a grace as long as the new period.
    expect(rows[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 6 });
  });
  it("a hand-set 120 on a daily job that gains hourly is kept, clamped under the new period", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    rows[0].graceMinutes = 120;
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 60, graceMinutes: 59 });
  });
  it("a grace a person set by hand is never shortened by the upgrade; a longer computed one wins", async () => {
    const one = proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]);
    mock.listProjects.mockResolvedValue(one);
    await watchInstalledCrons(input);
    rows[0].graceMinutes = 5;
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 * * * *", timeZone: null, jitterMinutes: 9 }]));
    await watchInstalledCrons(input);
    expect(rows[0].graceMinutes).toBe(15);
  });
  it("a hand-set 120 on a daily job that gains another daily schedule is kept", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    rows[0].graceMinutes = 120;
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 15 * * *", timeZone: null, jitterMinutes: 0 }]));
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ periodMinutes: 1440, graceMinutes: 120 });
  });
  it("a retired job is never brought up; a paused one is, and stays paused", async () => {
    const one = proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]);
    const two = proj([{ path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 15 * * *", timeZone: null, jitterMinutes: 0 }]);
    mock.listProjects.mockResolvedValue(one);
    await watchInstalledCrons(input);
    rows[0].status = "retired";
    mock.listProjects.mockResolvedValue(two);
    await watchInstalledCrons(input);
    expect(rows[0].schedule).toBe("0 9 * * *");
    rows[0].status = "paused";
    await watchInstalledCrons(input);
    expect(rows[0]).toMatchObject({ schedule: "0 15 * * *\n0 9 * * *", status: "paused" });
  });
  it("a schedule that never fires beside one that does is left out, and the install carries on", async () => {
    mock.listProjects.mockResolvedValue(proj([{ path: "/api/one", schedule: "0 0 31 2 *", timeZone: null, jitterMinutes: 0 }, { path: "/api/one", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }, { path: "/api/two", schedule: "0 9 * * *", timeZone: null, jitterMinutes: 0 }]));
    const watched = await watchInstalledCrons(input);
    expect(watched.crons).toHaveLength(2);
    expect(rows[0].schedule).toBe("0 9 * * *");
  });
});

