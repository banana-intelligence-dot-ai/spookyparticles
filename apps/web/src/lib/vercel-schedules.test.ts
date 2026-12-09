import { describe, expect, it } from "vitest";
import { decideRuns, expectedRuns, mergeSchedules, nextRun, pickSchedules, pickVercelSchedules, validTimeZone, validZoneCount } from "./vercel-schedules";

const ms = (value: string) => Date.parse(value);
const runs = (cron: string, start: string, end: string) => expectedRuns(cron, ms(start), ms(end))?.map((n) => new Date(n).toISOString());

describe("Vercel schedule definitions", () => {
  it("picks legacy crons from the project JSON", () => {
    expect(pickSchedules({
      crons: { definitions: [{ path: "/api/daily", schedule: "0 0 * * *", host: "secret.example" }] },
    })).toEqual([
      { name: "/api/daily", path: "/api/daily", schedule: "0 0 * * *", method: "GET", timeZone: null, jitterMinutes: 0 },
    ]);
    expect(pickSchedules({})).toEqual([]);
    expect(pickSchedules({ crons: { definitions: [null, { path: 1, schedule: "* * * * *" }] } })).toEqual([]);
  });

  it("maps active path cron schedules and skips unsupported definitions", () => {
    expect(pickVercelSchedules([
      { name: "billing", namespace: "default", timezone: "America/New_York", expression: { type: "cron", cron: "*/5 * * * *" }, jitter: 7, target: { type: "path", path: "/api/bill", requestMethod: "get" }, state: "active", source: "dynamic" },
      { name: "defaulted", timezone: "UTC", expression: { type: "cron", cron: "0 * * * *" }, target: { type: "path", path: "/api/default" }, state: "active" },
      { name: "high", timezone: "America/Not_A_Zone", expression: { type: "cron", cron: "0 * * * *" }, jitter: 99, target: { type: "path", path: "/api/high" }, state: "active" },
      { name: "low", expression: { type: "cron", cron: "0 * * * *" }, jitter: -4, target: { type: "path", path: "/api/low" }, state: "active" },
      { name: "function", expression: { type: "cron", cron: "0 * * * *" }, target: { type: "function", functionId: "fn_1" }, state: "active" },
      { name: "queue", expression: { type: "cron", cron: "0 * * * *" }, target: { type: "queue", topic: "work" }, state: "active" },
      { name: "once", expression: { type: "single", at: "2026-12-01T00:00:00Z" }, target: { type: "path", path: "/api/once" }, state: "active" },
      { name: "paused", expression: { type: "cron", cron: "0 * * * *" }, target: { type: "path", path: "/api/paused" }, state: "inactive" },
    ])).toEqual([
      { name: "billing", path: "/api/bill", schedule: "*/5 * * * *", method: "GET", timeZone: "America/New_York", jitterMinutes: 7 },
      { name: "defaulted", path: "/api/default", schedule: "0 * * * *", method: "POST", timeZone: null, jitterMinutes: 1 },
      { name: "high", path: "/api/high", schedule: "0 * * * *", method: "POST", timeZone: null, jitterMinutes: 15 },
      { name: "low", path: "/api/low", schedule: "0 * * * *", method: "POST", timeZone: null, jitterMinutes: 0 },
    ]);
  });

  it("merges crons and schedules and deduplicates by name and path", () => {
    const cron = { name: "daily", path: "/api/daily", schedule: "0 0 * * *", method: "GET", timeZone: null, jitterMinutes: 0 };
    const schedule = { ...cron, method: "POST" };
    const hourly = { ...cron, name: "hourly", schedule: "0 * * * *" };
    expect(mergeSchedules([cron], [schedule, hourly])).toEqual([cron, hourly]);
  });
});

describe("UTC cron", () => {
  it("handles every minute, steps, hourly and daily", () => {
    expect(runs("* * * * *", "2026-01-01T00:00:00Z", "2026-01-01T00:03:00Z")).toEqual(["2026-01-01T00:01:00.000Z", "2026-01-01T00:02:00.000Z", "2026-01-01T00:03:00.000Z"]);
    expect(runs("*/5 * * * *", "2026-01-01T00:01:00Z", "2026-01-01T00:11:00Z")).toEqual(["2026-01-01T00:05:00.000Z", "2026-01-01T00:10:00.000Z"]);
    expect(runs("0 * * * *", "2026-01-01T00:01:00Z", "2026-01-01T02:00:00Z")).toHaveLength(2);
    expect(nextRun("0 0 * * *", ms("2026-01-01T23:00:00Z"))).toBe(ms("2026-01-02T00:00:00Z"));
  });
  it("handles lists, ranges, weekdays, month boundaries and Sunday 7", () => {
    expect(runs("0 9 * * 1-5", "2026-01-30T09:00:00Z", "2026-02-02T09:00:00Z")).toEqual(["2026-02-02T09:00:00.000Z"]);
    expect(runs("0 0 1 * *", "2026-01-31T23:59:00Z", "2026-02-01T00:00:00Z")).toEqual(["2026-02-01T00:00:00.000Z"]);
    expect(nextRun("0 0 29 2 *", ms("2026-03-01T00:00:00Z"))).toBe(ms("2028-02-29T00:00:00Z"));
    expect(runs("0,30 9-10 * * 7", "2026-02-01T08:59:00Z", "2026-02-01T10:59:00Z")).toHaveLength(4);
    expect(runs("0 0 1 * 1", "2026-02-01T00:00:00Z", "2026-02-03T00:00:00Z")).toEqual(["2026-02-02T00:00:00.000Z"]);
  });
  it("rejects unsupported syntax and bad ranges", () => {
    for (const cron of ["@daily", "0 0 * *", "0 0 ? * *", "60 * * * *", "*/0 * * * *", "0 0 31-1 * *"]) expect(expectedRuns(cron, 0, 60_000)).toBeNull();
  });
});

describe("zoned cron", () => {
  it("places a New York 9am run at 14:00 UTC in winter", () => {
    expect(expectedRuns("0 9 * * *", ms("2026-01-01T13:59:00Z"), ms("2026-01-01T14:00:00Z"), 1, "America/New_York")).toEqual([ms("2026-01-01T14:00:00Z")]);
  });
  it("moves a New York morning check across the spring DST change", () => {
    expect(nextRun("35 7 * * 1-5", ms("2026-03-06T12:35:00Z"), "America/New_York")).toBe(ms("2026-03-09T11:35:00Z"));
    expect(nextRun("35 7 * * 1-5", ms("2026-03-05T12:35:00Z"), "America/New_York")).toBe(ms("2026-03-06T12:35:00Z"));
  });
  it("moves a New York morning check across the fall DST change", () => {
    expect(nextRun("35 7 * * 1-5", ms("2026-10-30T11:35:00Z"), "America/New_York")).toBe(ms("2026-11-02T12:35:00Z"));
    expect(nextRun("35 7 * * 1-5", ms("2026-10-29T11:35:00Z"), "America/New_York")).toBe(ms("2026-10-30T11:35:00Z"));
  });
  it("rejects unknown zones", () => {
    expect(validTimeZone("America/Not_A_Zone")).toBe(false);
    expect(expectedRuns("* * * * *", 0, 60_000, 1, "America/Not_A_Zone")).toBeNull();
  });
});

describe("request-count buckets", () => {
  const due = 10 * 60_000 + 5_000;
  const decide = (buckets: { atMs: number; path: string; status: number }[], now = due + 60_000) => decideRuns([due], buckets, "/job", 60_000, now);
  const bucket = (atMs: number, status = 200) => ({ atMs, path: "/job", status });
  it("matches on time, 40 seconds late in the same bucket, the next bucket, and the grace edge", () => {
    expect(decide([bucket(10 * 60_000)])[0].kind).toBe("ok");
    expect(decide([bucket(11 * 60_000)])[0].kind).toBe("ok");
    expect(decide([bucket(9 * 60_000)])[0].kind).toBe("ok");
    expect(decide([bucket(11 * 60_000)], due + 60_000)[0].kind).toBe("ok");
  });
  it("fails every error response, including route errors", () => {
    for (const status of [500, 404, 401]) expect(decide([bucket(10 * 60_000, status)])[0]).toMatchObject({ kind: "fail", status });
  });
  it("marks no bucket missed only after grace and consumes separate buckets for close runs", () => {
    expect(decide([], due + 59_999)).toEqual([]);
    expect(decide([], due + 60_000)[0].kind).toBe("missed");
    expect(decideRuns([due, due + 60_000], [bucket(10 * 60_000), bucket(11 * 60_000)], "/job", 60_000, due + 120_000).map((x) => x.kind)).toEqual(["ok", "ok"]);
    expect(decideRuns([due, due + 60_000], [bucket(10 * 60_000)], "/job", 60_000, due + 120_000).map((x) => x.kind)).toEqual(["ok", "missed"]);
  });
});

describe("time zone check cache", () => {
  it("keeps only valid short zones: 600 distinct invalid long strings leave the cache size unchanged", () => {
    expect(validTimeZone("America/Chicago")).toBe(true);
    const before = validZoneCount();
    for (let n = 0; n < 600; n++) expect(validTimeZone(`Not/A_Zone_${n}_${"x".repeat(70)}`)).toBe(false);
    for (let n = 0; n < 600; n++) expect(validTimeZone(`Not/A_Zone_${n}`)).toBe(false);
    expect(validZoneCount()).toBe(before);
  });
  it("does not cache a valid name longer than 64 characters", () => {
    const before = validZoneCount();
    expect(validTimeZone("x".repeat(70))).toBe(false);
    expect(validZoneCount()).toBe(before);
  });
});

describe("UTC skip at the edges of the calendar", () => {
  // The plain minute-by-minute scan, as the answer key.
  const scan = (expression: string, after: number, through: number) => {
    const [minute, hour, day, month] = expression.split(" ").map((p) => Number(p));
    const out: number[] = [];
    for (let at = Math.floor(after / 60_000) * 60_000 + 60_000; at <= through; at += 60_000) {
      const d = new Date(at);
      if (d.getUTCMinutes() === minute && d.getUTCHours() === hour && d.getUTCDate() === day && d.getUTCMonth() + 1 === month) out.push(at);
    }
    return out;
  };
  it("a year-50 start gives the same runs as the plain scan", () => {
    const start = new Date(0);
    start.setUTCFullYear(50, 10, 20);
    start.setUTCHours(0, 0, 0, 0);
    const from = start.getTime();
    const through = from + 90 * 86_400_000;
    const expected = scan("30 4 15 1", from, through);
    expect(expected).toHaveLength(1);
    expect(expectedRuns("30 4 15 1 *", from, through)).toEqual(expected);
    expect(new Date(expected[0]).getUTCFullYear()).toBe(51);
  });
});
