import { describe, expect, it } from "vitest";
import { buildFactoryPanel, factoryOptions, factoryPanelQueries } from "./factory-panel";
import { schema } from "@/db";
import { drizzle } from "drizzle-orm/neon-serverless";
import type { Claim } from "@/lib/claims";

const at = (day: number, hour = 12) => new Date(`2026-11-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:00:00.000Z`);
const job = (id: string, name: string, factory: string | null, project: string | null = null, status: "up" | "down" = "up") => ({ id, name, factory, metricName: "rank", project, status, lastPingAt: null, createdAt: at(20), periodMinutes: 60, graceMinutes: 10, schedule: null, timeZone: null, source: "manual" as const, evidenceState: null, nextDueAt: null });
const ping = (jobId: string, kind: "ok" | "fail" | "start", day: number, value: number | null, model: string | null, inputTokens: number | null, outputTokens: number | null, estimatedUsd: number | null, env: "prod" | "dev" | null = null, note: string | null = null) => ({ jobId, kind, note, at: at(day), value, model, env, inputTokens, outputTokens, estimatedUsd, runId: `run-${day}`, startedAt: new Date(at(day).getTime() - 60_000) as Date | null, finishedAt: null as Date | null });

const now = at(30).getTime();
const panel = (jobs: ReturnType<typeof job>[], pings: ReturnType<typeof ping>[], claims: Claim[] = []) => {
  const groups = new Map<string, { jobId: string; model: string | null; env: "prod" | "dev" | null; runs: number; passes: number; reportedRuns: number; passingTokenValueRuns: number; inputTokens: number | null; outputTokens: number | null; tokenValueUsd: number | null }>();
  for (const p of pings.filter((item) => item.kind !== "start" && item.at.getTime() >= now - 7 * 86_400_000)) {
    const key = `${p.jobId}:${p.model}:${p.env}`;
    const row = groups.get(key) ?? { jobId: p.jobId, model: p.model, env: p.env, runs: 0, passes: 0, reportedRuns: 0, passingTokenValueRuns: 0, inputTokens: null, outputTokens: null, tokenValueUsd: null };
    row.runs++;
    row.passes += Number(p.kind === "ok");
    row.reportedRuns += Number(p.inputTokens !== null || p.outputTokens !== null || p.estimatedUsd !== null);
    row.passingTokenValueRuns += Number(p.kind === "ok" && p.estimatedUsd !== null);
    if (p.inputTokens !== null) row.inputTokens = (row.inputTokens ?? 0) + p.inputTokens;
    if (p.outputTokens !== null) row.outputTokens = (row.outputTokens ?? 0) + p.outputTokens;
    if (p.estimatedUsd !== null) row.tokenValueUsd = (row.tokenValueUsd ?? 0) + p.estimatedUsd;
    groups.set(key, row);
  }
  return buildFactoryPanel(jobs, pings, [...groups.values()], now, claims);
};
describe("factory panel", () => {
  it("cleans and cuts the last run note without adding it to recent runs", () => {
    const cleaned = panel(
      [job("a", "Research", "News")],
      [ping("a", "fail", 30, null, null, null, null, null, null, "  timed\n out\t after   upload  ")],
    ).factories[0].stations[0];
    const cut = panel(
      [job("a", "Research", "News")],
      [ping("a", "fail", 30, null, null, null, null, null, null, ` ${"x".repeat(201)} `)],
    ).factories[0].stations[0];

    expect(cleaned.lastRun?.note).toBe("timed out after upload");
    expect(cut.lastRun?.note).toBe(`${"x".repeat(200)}...`);
    expect(cleaned.recentRuns[0]).not.toHaveProperty("note");
  });

  it("returns null when the last run note is blank", () => {
    const station = panel(
      [job("a", "Research", "News")],
      [ping("a", "fail", 30, null, null, null, null, null, null, " \n\t ")],
    ).factories[0].stations[0];

    expect(station.lastRun?.note).toBeNull();
  });

  it("shows a matching claim only on a down station with a project", () => {
    const claim: Claim = { project: "owner/news", apiKeyId: "key-1", agent: "Fixer", at: at(29).toISOString(), until: at(30).toISOString() };
    const stations = panel([
      job("a", "Down claimed", "News", "owner/news", "down"),
      job("b", "Up claimed", "News", "owner/news", "up"),
      job("c", "Down no project", "News", null, "down"),
    ], [], [claim]).factories[0].stations;

    expect(stations.find((station) => station.id === "a")).toMatchObject({
      project: "owner/news",
      claim: { agent: "Fixer", at: claim.at, until: claim.until },
    });
    expect(stations.find((station) => station.id === "a")?.claim).not.toHaveProperty("apiKeyId");
    expect(stations.find((station) => station.id === "b")).toMatchObject({ project: "owner/news", claim: null });
    expect(stations.find((station) => station.id === "c")).toMatchObject({ project: null, claim: null });
  });

  it("splits factory, station and model usage and recent pass rates by env", () => {
    const news = panel([job("a", "Writer", "News"), job("b", "Research", "News")], [
      ping("a", "ok", 27, 1, "gpt-6", 10, 2, 0.02, "prod"),
      ping("a", "fail", 28, 2, "gpt-6", 4, 1, 0.01, "dev"),
      ping("a", "ok", 29, 3, "gpt-6", null, null, null),
      ping("b", "ok", 30, 4, "claude-4", 8, 3, 0.03, "prod"),
    ]).factories[0];
    expect(news.last20ByEnv).toMatchObject({ prod: { label: "prod", last20Runs: 2, passRate: 1 }, dev: { label: "dev", last20Runs: 1, passRate: 0 }, mixed: { label: "dev + prod mixed", last20Runs: 1, passRate: 1 } });
    expect(news.stations[0].last20ByEnv.mixed).toMatchObject({ label: "dev + prod mixed", last20Runs: 0, passRate: null });
    expect(news.stations[1].last20ByEnv).toMatchObject({ prod: { last20Runs: 1, passRate: 1 }, dev: { last20Runs: 1, passRate: 0 }, mixed: { last20Runs: 1, passRate: 1 } });
    expect(news.last20ByModel["gpt-6"].byEnv).toMatchObject({ prod: { last20Runs: 1, passRate: 1 }, dev: { last20Runs: 1, passRate: 0 }, mixed: { last20Runs: 1, passRate: 1 } });
    expect(news.last20ByEnv.mixed).not.toHaveProperty("byModel");
    expect(news.usage7d).toMatchObject({ runs: 4, passes: 3, reportedRuns: 3, tokenValueUsd: 0.06, tokenValuePerPassingRun: 0.03 });
    expect(news.usage7d.byEnv).toMatchObject({
      prod: { runs: 2, passes: 2, reportedRuns: 2, inputTokens: 18, outputTokens: 5, totalTokens: 23, tokenValueUsd: 0.05, tokenValuePerPassingRun: 0.025 },
      dev: { runs: 1, passes: 0, reportedRuns: 1, inputTokens: 4, tokenValueUsd: 0.01, tokenValuePerPassingRun: null },
      mixed: { label: "dev + prod mixed", runs: 1, passes: 1, reportedRuns: 0, inputTokens: null, outputTokens: null, tokenValueUsd: null, tokenValuePerPassingRun: null },
    });
    expect(news.usage7d.byEnv.prod).not.toHaveProperty("byModel");
    expect(news.stations[1].usage7d.byEnv.mixed).toMatchObject({ runs: 1, reportedRuns: 0, tokenValueUsd: null });
    expect(news.usage7d.byModel["gpt-6"].byEnv).toMatchObject({ prod: { runs: 1, passes: 1, tokenValueUsd: 0.02 }, dev: { runs: 1, passes: 0, tokenValueUsd: 0.01 }, mixed: { runs: 1, passes: 1, reportedRuns: 0 } });
    expect(news.stations[1].lastRun).toMatchObject({ env: "mixed", envLabel: "dev + prod mixed" });
    expect(JSON.stringify(news)).not.toMatch(/"(?:totalUsd|costPerPassingRun|passingCostRuns|estimatedUsd)":/);
  });

  it("reports full usage, last run, last 20 pass rate and metric trend by model", () => {
    const result = panel(
      [job("b", "Writer", "News"), job("a", "Research", "News"), job("x", "Other", null)],
      [ping("b", "ok", 20, 10, "gpt-6", 100, 20, 0.05), ping("b", "fail", 29, 0, "gpt-6", 10, 2, 0.01), ping("a", "start", 28, null, "gpt-6", 7, 1, 0.01), ping("a", "ok", 30, 5, "claude-4", 40, 10, 0.02)]);
    const news = result.factories[0];
    expect(news.stations.map((s) => s.name)).toEqual(["Research", "Writer"]);
    expect(news).toMatchObject({ last20Runs: 3, passRate: 2 / 3, usage7d: { runs: 2, passes: 1, reportedRuns: 2, inputTokens: 50, outputTokens: 12, totalTokens: 62, tokenValueUsd: 0.03, tokenValuePerPassingRun: 0.03 } });
    expect(news.usage7d.byModel["gpt-6"]).toMatchObject({ runs: 1, passes: 0, reportedRuns: 1, inputTokens: 10, outputTokens: 2, tokenValueUsd: 0.01, tokenValuePerPassingRun: null });
    expect(news.usage7d.byModel["claude-4"]).toMatchObject({ runs: 1, passes: 1, reportedRuns: 1, totalTokens: 50, tokenValuePerPassingRun: 0.02 });
    expect(news.stations[1]).toMatchObject({ last20Runs: 2, passRate: 0.5, lastRun: { status: "fail", runId: "run-29", durationMs: 60_000, env: "mixed", envLabel: "dev + prod mixed", metricName: "rank", metricValue: 0 }, metricTrend: [{ at: at(20).toISOString(), value: 10 }, { at: at(29).toISOString(), value: 0 }] });
    expect(JSON.stringify(result)).not.toContain("trace");
    expect(JSON.stringify(result)).not.toContain("pingUrl");
  });

  it("returns null usage and zero reported runs when no run reported usage", () => {
    const usage = panel(
      [job("a", "Research", "News")],
      [ping("a", "ok", 30, 5, null, null, null, null)],
    ).factories[0].usage7d;

    expect(usage).toMatchObject({ runs: 1, passes: 1, reportedRuns: 0, inputTokens: null, outputTokens: null, totalTokens: null, tokenValueUsd: null, tokenValuePerPassingRun: null });
    expect(usage.byModel["not reported"]).toMatchObject({ runs: 1, passes: 1, reportedRuns: 0, inputTokens: null, outputTokens: null, totalTokens: null, tokenValueUsd: null, tokenValuePerPassingRun: null });
    expect(usage.byModel).not.toHaveProperty("unknown");
  });

  it("uses session-log usage only when the ping has no usage of its own", () => {
    const backfilled = {
      ...ping("a", "ok", 30, 5, null, null, null, null),
      usageModel: "claude-opus-5-5",
      usageInputTokens: 120,
      usageOutputTokens: 30,
      usageEstimatedUsd: 0.0012,
    };
    const own = {
      ...ping("b", "ok", 30, 5, "gpt-6", 10, 2, 0.02),
      usageModel: "claude-opus-5-5",
      usageInputTokens: 999,
      usageOutputTokens: 999,
      usageEstimatedUsd: 9.99,
    };
    const result = buildFactoryPanel(
      [job("a", "Research", "News"), job("b", "Writer", "News")],
      [backfilled, own],
      [
        { jobId: "a", model: "claude-opus-5-5", env: null, runs: 1, passes: 1, reportedRuns: 1, passingTokenValueRuns: 1, inputTokens: 120, outputTokens: 30, tokenValueUsd: 0.0012 },
        { jobId: "b", model: "gpt-6", env: null, runs: 1, passes: 1, reportedRuns: 1, passingTokenValueRuns: 1, inputTokens: 10, outputTokens: 2, tokenValueUsd: 0.02 },
      ],
      now,
    ).factories[0];

    expect(result.stations[0].lastRun).toMatchObject({ model: "claude-opus-5-5", inputTokens: 120, outputTokens: 30, tokenValueUsd: 0.0012, usageSource: "session_logs" });
    expect(result.stations[1].lastRun).toMatchObject({ model: "gpt-6", inputTokens: 10, outputTokens: 2, tokenValueUsd: 0.02, usageSource: "ping" });
    expect(result.usage7d).toMatchObject({ inputTokens: 130, outputTokens: 32, tokenValueUsd: 0.0212 });

    const ownValue = buildFactoryPanel([job("a", "Research", "News")], [{ ...backfilled, estimatedUsd: 0.03 }], [], now).factories[0].stations[0].lastRun;
    expect(ownValue).toMatchObject({ inputTokens: 120, outputTokens: 30, tokenValueUsd: 0.03, usageSource: "session_logs" });
  });

  it("sums only reported usage and exposes the partial reporting base", () => {
    const usage = panel(
      [job("a", "Research", "News")],
      [
        ping("a", "ok", 28, 1, null, 10, null, null),
        ping("a", "ok", 29, 2, "gpt-6", null, 5, 0.02),
        ping("a", "fail", 30, 3, "gpt-6", null, null, 0.01),
      ],
    ).factories[0].usage7d;

    expect(usage).toMatchObject({ runs: 3, passes: 2, reportedRuns: 3, passingTokenValueRuns: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15, tokenValueUsd: 0.03, tokenValuePerPassingRun: 0.03 });
    expect(usage.byModel["not reported"]).toMatchObject({ runs: 1, reportedRuns: 1, inputTokens: 10, outputTokens: null, totalTokens: 10, tokenValueUsd: null, tokenValuePerPassingRun: null });
    expect(usage.byModel["gpt-6"]).toMatchObject({ runs: 2, reportedRuns: 2, passingTokenValueRuns: 1, inputTokens: null, outputTokens: 5, totalTokens: 5, tokenValueUsd: 0.03, tokenValuePerPassingRun: 0.03 });
  });

  it("returns null cost per passing run when no pass reported cost", () => {
    const news = panel(
      [job("a", "Research", "News")],
      [
        ping("a", "ok", 29, 2, "gpt-6", null, null, null),
        ping("a", "fail", 30, 3, "gpt-6", null, null, 0.01),
      ],
    ).factories[0];

    expect(news.usage7d).toMatchObject({ passingTokenValueRuns: 0, tokenValueUsd: 0.01, tokenValuePerPassingRun: null });
    expect(news.stations[0].usage7d).toMatchObject({ passingTokenValueRuns: 0, tokenValueUsd: 0.01, tokenValuePerPassingRun: null });
    expect(news.usage7d.byModel["gpt-6"]).toMatchObject({ passingTokenValueRuns: 0, tokenValueUsd: 0.01, tokenValuePerPassingRun: null });
  });

  it("limits pass rate and trend to the last 20 runs", () => {
    const history = Array.from({ length: 22 }, (_, i) => ({ ...ping("a", i < 2 ? "fail" : "ok", 30, i, "gpt-6", 1, 0, 0.0001), at: new Date(now + i * 1000) }));
    const station = panel([job("a", "Research", "News")], history).factories[0].stations[0];
    expect(station.last20Runs).toBe(20);
    expect(station.passRate).toBe(1);
    expect(station.metricTrend).toHaveLength(20);
    expect(station.metricTrend[0].value).toBe(2);
  });

  it("returns the newest 20 recent runs with null telemetry and stale durations removed", () => {
    const history = Array.from({ length: 22 }, (_, i) => {
      const pingAt = new Date(now + i * 1000);
      const finishedAt = i === 20 ? null : new Date(pingAt.getTime() + 30_000);
      return {
        ...ping("a", i % 2 ? "fail" : "ok", 30, i === 20 ? null : i, i === 20 ? null : "gpt-6", 1, 0, i === 20 ? null : i / 1000, i % 3 ? "prod" : "dev"),
        at: pingAt,
        runId: `run-${i}`,
        startedAt: i === 21 ? new Date(finishedAt!.getTime() - 62 * 60 * 60 * 1000) : i === 19 ? new Date(finishedAt!.getTime() + 60_000) : new Date(pingAt.getTime() - 60_000),
        finishedAt,
      };
    });
    const station = panel([job("a", "Research", "News")], history).factories[0].stations[0];

    expect(station.recentRuns).toHaveLength(20);
    expect(station.recentRuns.map((run) => run.metricValue)).toEqual([21, ...Array.from({ length: 19 }, (_, i) => 19 - i)]);
    expect(station.recentRuns[0]).toEqual({ status: "fail", at: new Date(now + 51_000).toISOString(), env: "dev", model: "gpt-6", metricValue: 21, tokenValueUsd: 0.021, durationMs: null });
    expect(station.recentRuns[1]).toEqual({ status: "fail", at: new Date(now + 49_000).toISOString(), env: "prod", model: "gpt-6", metricValue: 19, tokenValueUsd: 0.019, durationMs: null });
    expect(station.recentRuns[2].durationMs).toBe(90_000);
    expect(station.lastRun).toMatchObject({ runId: "run-21", durationMs: null, durationNote: "start time looks stale" });
  });

  it("orders runs by finish time and gives lastRun and recentRuns the same duration", () => {
    const laterPing = {
      ...ping("a", "ok", 30, 2, "gpt-6", 1, 0, 0.002),
      at: new Date("2026-11-30T12:02:00.000Z"),
      runId: "later-ping",
      startedAt: new Date("2026-11-30T12:01:00.000Z"),
    };
    const laterFinish = {
      ...ping("a", "fail", 30, 1, "gpt-6", 1, 0, 0.001),
      at: new Date("2026-11-30T12:00:00.000Z"),
      runId: "later-finish",
      startedAt: new Date("2026-11-30T11:59:00.000Z"),
      finishedAt: new Date("2026-11-30T12:05:00.000Z"),
    };

    const station = panel([job("a", "Research", "News")], [laterPing, laterFinish]).factories[0].stations[0];

    expect(station.recentRuns.map((run) => run.at)).toEqual([
      "2026-11-30T12:05:00.000Z",
      "2026-11-30T12:02:00.000Z",
    ]);
    expect(station.lastRun).toMatchObject({ runId: "later-finish", durationMs: 6 * 60_000 });
    expect(station.recentRuns[0].durationMs).toBe(station.lastRun?.durationMs);
  });

  it("shows measured values from the last 20 runs", () => {
    const history = Array.from({ length: 25 }, (_, i) => ({ ...ping("a", "ok", 30, i < 3 ? null : i, "gpt-6", 1, 0, 0), at: new Date(now + i * 1000) }));
    const station = panel([job("a", "Research", "News")], history).factories[0].stations[0];
    expect(station.metricTrend).toHaveLength(20);
    expect(station.metricTrend[0].value).toBe(5);
  });

  it("shows 20 weekly runs across more than 30 days", () => {
    const history = Array.from({ length: 20 }, (_, i) => ({ ...ping("a", "ok", 30, i, "gpt-6", 1, 0, 0), at: new Date(now - i * 7 * 86_400_000) }));
    const station = panel([job("a", "Research", "News")], history).factories[0].stations[0];
    expect(station.last20Runs).toBe(20);
    expect(station.metricTrend).toHaveLength(20);
    expect(station.lastRun?.runId).toBe("run-30");
  });

  it("validates the optional factory filter", () => {
    expect(factoryOptions({})).toEqual({ factory: null });
    expect(factoryOptions({ factory: " News " })).toEqual({ factory: "News" });
    expect(() => factoryOptions({ factory: " " })).toThrow("factory");
  });

  it("uses a lateral top-20 read per station and aggregates seven days in SQL", () => {
    const db = drizzle.mock({ schema });
    const { historyQuery, usageQuery } = factoryPanelQueries(db, ["own-id"], now);
    const history = historyQuery.toSQL();
    const usage = usageQuery.toSQL();
    expect(history.sql).toMatch(/join lateral \(select .* from "checkin_pings" .*where .*"job_id" = .*"id".*order by coalesce\(.*"finished_at", .*"at"\) desc.*limit \$\d+\) "recent" on true/i);
    expect(history.sql).toContain('left join lateral (select "model", "input_tokens", "output_tokens", "estimated_usd" from "checkin_ping_usage"');
    expect(history.sql).not.toContain("row_number");
    expect(history.sql).not.toContain('"at" >=');
    expect(history.sql.match(/"note"/g)).toHaveLength(2);
    expect(history.params).toContain("own-id");
    expect(history.params).toContain(20);
    expect(usage.sql).toContain('group by');
    expect(usage.sql).toContain('sum(');
    expect(usage.params).toContain("own-id");
    expect(JSON.stringify(usage.params)).toContain(new Date(now - 7 * 86_400_000).toISOString());
  });

  it("gives every column of the recent-runs subquery its own name (Postgres rejects a repeated one)", () => {
    const db = drizzle.mock({ schema });
    const { historyQuery } = factoryPanelQueries(db, ["own-id"], now);
    const list = historyQuery.toSQL().sql.match(/^select (.*?) from "checkin_jobs"/i)?.[1] ?? "";
    const names = [...list.matchAll(/"recent"\."([^"]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });
});
