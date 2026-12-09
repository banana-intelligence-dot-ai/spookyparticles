import { describe, expect, it } from "vitest";
import {
  clusters,
  dayMarks,
  dueIn,
  historyStart,
  leadLine,
  missingFields,
  modelName,
  orderFactories,
  runTokens,
  shortName,
  splitStations,
  tracePoints,
  weekTotals,
  WINDOW_MS,
  type Factory,
  type Station,
} from "./factories-model";

const NOW = Date.parse("2026-11-30T23:00:00-08:00");
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();

function station(id: string, status: string, ran: boolean, extra: Partial<NonNullable<Station["lastRun"]>> = {}): Station {
  return {
    id,
    name: `CMO / ${id}`,
    status,
    last20Runs: ran ? 3 : 0,
    passRate: ran ? 1 : null,
    lastRun: ran
      ? { status: status === "down" ? "fail" : "ok", finishedAt: iso(14), model: null, env: "mixed", tokenValueUsd: null, metricName: null, metricValue: null, ...extra }
      : null,
  };
}

function factory(name: string, stations: Station[], usage: Partial<Factory["usage7d"]> = {}): Factory {
  return { name, last20Runs: 0, passRate: null, stations, usage7d: { runs: 0, passes: 0, reportedRuns: 0, totalTokens: null, tokenValueUsd: null, ...usage } };
}

describe("shortName", () => {
  it("drops the factory prefix in each form", () => {
    expect(shortName("CMO", "CMO / aeo")).toBe("aeo");
    expect(shortName("CMO", "CMO: aeo")).toBe("aeo");
    expect(shortName("CMO", "CMO station: aeo")).toBe("aeo");
    expect(shortName("CMO", "Artifact News build")).toBe("Artifact News build");
  });
});

describe("order", () => {
  it("puts factories with a broken station first and keeps the API order otherwise", () => {
    const a = factory("A", [station("a", "up", true)]);
    const b = factory("B", [station("b", "down", true)]);
    const c = factory("C", [station("c", "up", true)]);
    expect(orderFactories([a, b, c]).map((f) => f.name)).toEqual(["B", "A", "C"]);
  });

  it("splits stations into ran (broken first) and waiting", () => {
    const { ran, waiting } = splitStations([station("ok", "up", true), station("new", "new", false), station("bad", "down", true)]);
    expect(ran.map((s) => s.id)).toEqual(["bad", "ok"]);
    expect(waiting.map((s) => s.id)).toEqual(["new"]);
  });
});

describe("leadLine", () => {
  it("names the broken station and counts the passing ones", () => {
    const f = factory("CMO", [station("x-post", "down", true), station("aeo", "up", true), station("seo", "up", true), station("new", "new", false)]);
    expect(leadLine([f], NOW)).toEqual({ broken: { id: "x-post", name: "x-post" }, head: " failed 14h ago.", sub: "The other 2 stations that ran are passing." });
  });

  it("says one passing station in the singular and counts extra failures", () => {
    const f = factory("CMO", [station("a", "down", true), station("b", "down", true), station("c", "up", true)]);
    expect(leadLine([f], NOW)).toMatchObject({ head: " and 1 more failed 14h ago.", sub: "The other station that ran is passing." });
  });

  it("is plain when nothing failed or nothing ran", () => {
    expect(leadLine([factory("A", [station("a", "up", true)])], NOW)).toEqual({ broken: null, head: "The one station that ran is passing.", sub: null });
    expect(leadLine([factory("A", [station("a", "new", false)])], NOW).head).toBe("1 station is waiting for a first run.");
    expect(leadLine([], NOW).head).toBe("No factory has sent a run yet.");
  });
});

describe("weekTotals", () => {
  it("adds runs and only the token value that was reported", () => {
    const t = weekTotals([
      factory("A", [], { runs: 10, passes: 9, reportedRuns: 4, totalTokens: 1200, tokenValueUsd: 2.5 }),
      factory("B", [], { runs: 10, passes: 10, reportedRuns: 0, tokenValueUsd: null }),
    ]);
    expect(t).toEqual({ runs: 20, passRate: 0.95, reportedRuns: 4, totalTokens: 1200, tokenValueUsd: 2.5 });
  });

  it("has no token value when no factory reported one", () => {
    expect(weekTotals([factory("A", [], { runs: 2, passes: 2 })]).tokenValueUsd).toBeNull();
  });
});

describe("tracePoints", () => {
  it("places runs across the 7-day window and drops older or future ones", () => {
    const pts = tracePoints(
      [
        { status: "ok", at: new Date(NOW).toISOString(), tokenValueUsd: null },
        { status: "fail", at: new Date(NOW - WINDOW_MS / 2).toISOString(), tokenValueUsd: null },
        { status: "ok", at: new Date(NOW - WINDOW_MS - 1).toISOString(), tokenValueUsd: null },
        { status: "ok", at: new Date(NOW + 60_000).toISOString(), tokenValueUsd: null },
        { status: "ok", at: "not a date", tokenValueUsd: null },
      ],
      NOW,
    );
    expect(pts).toEqual([
      { x: 1, fail: false },
      { x: 0.5, fail: true },
    ]);
  });

  it("handles a station with no run list", () => {
    expect(tracePoints(undefined, NOW)).toEqual([]);
  });
});

describe("dueIn", () => {
  it("says when the next run is due, or that it is overdue", () => {
    expect(dueIn(iso(-10), NOW)).toBe("in 10h");
    expect(dueIn(iso(-0.4), NOW)).toBe("in 24m");
    expect(dueIn(iso(-50), NOW)).toBe("in 2d");
    expect(dueIn(iso(1), NOW)).toBe("overdue");
    expect(dueIn(null, NOW)).toBeNull();
  });
});

describe("historyStart", () => {
  const run = (hoursAgo: number) => ({ status: "ok" as const, at: iso(hoursAgo), tokenValueUsd: null });
  it("marks where a short history starts, and says when the 20-run cap cut it", () => {
    const short = historyStart([run(1), run(24)], NOW);
    expect(short?.x).toBeCloseTo(1 - 24 / (7 * 24), 9);
    expect(short?.capped).toBe(false);
    expect(historyStart(Array.from({ length: 20 }, (_, i) => run(i)), NOW)?.capped).toBe(true);
  });
  it("is null when the history reaches past the window or is empty", () => {
    expect(historyStart([run(1), run(200)], NOW)).toBeNull();
    expect(historyStart([], NOW)).toBeNull();
  });
});

describe("clusters", () => {
  it("joins runs within 4 hours into one tick with a count, and keeps a failure red", () => {
    const h = 1 / (7 * 24);
    expect(clusters([{ x: 0.5, fail: false }, { x: 0.5 + h, fail: true }, { x: 0.9, fail: false }])).toEqual([
      { x: 0.5 + h, n: 2, fail: true },
      { x: 0.9, n: 1, fail: false },
    ]);
    expect(clusters([])).toEqual([]);
  });
});

describe("dayMarks", () => {
  it("marks each Pacific midnight in the window with its weekday", () => {
    const marks = dayMarks(NOW);
    expect(marks.map((m) => m.label)).toEqual(["Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Mon"]);
    const last = marks[marks.length - 1];
    expect(last.x).toBeCloseTo(1 - 23 / (7 * 24), 6);
    expect(marks.every((m) => m.x >= 0 && m.x <= 1)).toBe(true);
  });
});

describe("plain words", () => {
  it("shortens Claude model ids", () => {
    expect(modelName("claude-opus-5-5")).toBe("opus 5.5");
    expect(modelName("gpt-5.6-sol")).toBe("gpt-5.6-sol");
    expect(modelName(null)).toBeNull();
  });

  it("names the numbers no run sends, once", () => {
    expect(missingFields([station("a", "up", true), station("b", "new", false)])).toEqual(["a metric", "tokens", "the model"]);
    expect(missingFields([station("a", "up", true, { metricName: "posts", metricValue: 1, model: "claude-opus-5-5" }), station("b", "up", true)])).toEqual(["tokens"]);
    const codex = station("a", "up", true, { model: "gpt-5.6-sol", inputTokens: 100, outputTokens: 25, tokenValueUsd: null });
    expect(runTokens(codex.lastRun!)).toBe(125);
    expect(missingFields([codex])).toEqual(["a metric"]);
    expect(missingFields([station("b", "new", false)])).toEqual([]);
  });
});
