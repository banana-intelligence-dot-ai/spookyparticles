import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { checkinStatus, cleanFactory } from "@/lib/checkins";
import { claimFor, claimsFor, type Claim } from "@/lib/claims";
import { ApiError } from "@/lib/api-error";

type Job = Pick<typeof schema.checkinJobs.$inferSelect, "id" | "name" | "factory" | "metricName" | "project" | "status" | "lastPingAt" | "createdAt" | "periodMinutes" | "graceMinutes" | "schedule" | "timeZone" | "source" | "evidenceState" | "nextDueAt">;
type Ping = Pick<typeof schema.checkinPings.$inferSelect, "jobId" | "kind" | "note" | "at" | "value" | "model" | "env" | "inputTokens" | "outputTokens" | "runId" | "startedAt" | "finishedAt" | "estimatedUsd"> & {
  usageModel?: string | null;
  usageInputTokens?: number | null;
  usageOutputTokens?: number | null;
  usageEstimatedUsd?: number | null;
};

type Env = "prod" | "dev" | "mixed";
const ENVS: Env[] = ["prod", "dev", "mixed"];
const envOf = (env: Ping["env"]): Env => env ?? "mixed";
const modelOf = (row: { model: string | null; usageModel?: string | null }) => row.model ?? row.usageModel ?? "not reported";
const envLabel = (env: Env) => env === "mixed" ? "dev + prod mixed" : env;

type UsageRow = { jobId: string; model: string | null; env: Ping["env"]; runs: number; passes: number; reportedRuns: number; passingTokenValueRuns: number; inputTokens: number | null; outputTokens: number | null; tokenValueUsd: number | null };
type UsageItem = { runs: number; passes: number; reportedRuns: number; passingTokenValueRuns: number; inputTokens: number | null; outputTokens: number | null; totalTokens: number | null; tokenValueUsd: number | null; tokenValuePerPassingRun: number | null };
type ModelUsage = UsageItem & { byEnv: Record<Env, UsageItem & { label: string }> };
type Usage = UsageItem & { byModel: Record<string, ModelUsage>; byEnv: Record<Env, UsageItem & { label: string }> };
const MAX_RUN_DURATION_MS = 24 * 60 * 60 * 1000;

export function factoryOptions(input: { factory?: unknown }) {
  const factory = input.factory == null ? null : cleanFactory(input.factory);
  if (input.factory != null && factory === null) throw new ApiError(400, "factory", "factory: 1 to 60 characters");
  return { factory };
}

function usageItem(rows: UsageRow[]): UsageItem {
  let runs = 0, passes = 0, reportedRuns = 0, passingTokenValueRuns = 0;
  let inputTokens: number | null = null, outputTokens: number | null = null, tokenValueUsd: number | null = null;
  for (const row of rows) {
    runs += row.runs;
    passes += row.passes;
    reportedRuns += row.reportedRuns;
    passingTokenValueRuns += row.passingTokenValueRuns;
    if (row.inputTokens !== null) inputTokens = (inputTokens ?? 0) + row.inputTokens;
    if (row.outputTokens !== null) outputTokens = (outputTokens ?? 0) + row.outputTokens;
    if (row.tokenValueUsd !== null) tokenValueUsd = (tokenValueUsd ?? 0) + row.tokenValueUsd;
  }
  const totalTokens = inputTokens === null && outputTokens === null ? null : (inputTokens ?? 0) + (outputTokens ?? 0);
  if (tokenValueUsd !== null) tokenValueUsd = Number(tokenValueUsd.toFixed(6));
  const tokenValuePerPassingRun = passingTokenValueRuns > 0 && tokenValueUsd !== null ? tokenValueUsd / passingTokenValueRuns : null;
  return { runs, passes, reportedRuns, passingTokenValueRuns, inputTokens, outputTokens, totalTokens, tokenValueUsd, tokenValuePerPassingRun };
}

function usage(rows: UsageRow[]): Usage {
  const models = [...new Set(rows.map(modelOf))];
  const byModel = Object.create(null) as Usage["byModel"];
  for (const model of models) {
    const modelRows = rows.filter((row) => modelOf(row) === model);
    byModel[model] = { ...usageItem(modelRows), byEnv: Object.fromEntries(ENVS.map((env) => [env, { label: envLabel(env), ...usageItem(modelRows.filter((row) => envOf(row.env) === env)) }])) as ModelUsage["byEnv"] };
  }
  const byEnv = Object.fromEntries(ENVS.map((env) => [env, { label: envLabel(env), ...usageItem(rows.filter((row) => envOf(row.env) === env)) }])) as Usage["byEnv"];
  return { ...usageItem(rows), byModel, byEnv };
}

function recentStats(history: Ping[]) {
  return { last20Runs: history.length, passRate: history.length ? history.filter((ping) => ping.kind === "ok").length / history.length : null };
}

function recentByModel(history: Ping[]) {
  return Object.fromEntries([...new Set(history.map(modelOf))].map((model) => {
    const runs = history.filter((ping) => modelOf(ping) === model);
    return [model, { ...recentStats(runs), byEnv: Object.fromEntries(ENVS.map((env) => [env, { label: envLabel(env), ...recentStats(runs.filter((ping) => envOf(ping.env) === env)) }])) }];
  }));
}

function recentByEnv(history: Ping[]) {
  return Object.fromEntries(ENVS.map((env) => [env, { label: envLabel(env), ...recentStats(history.filter((ping) => envOf(ping.env) === env)) }])) as Record<Env, { label: string; last20Runs: number; passRate: number | null }>;
}

export function runFinishedAt(run: { finishedAt: Date | null; at: Date }) {
  return run.finishedAt ?? run.at;
}

function runDuration(run: Pick<Ping, "startedAt" | "finishedAt" | "at">) {
  if (!run.startedAt) return { durationMs: null, stale: false };
  const durationMs = runFinishedAt(run).getTime() - run.startedAt.getTime();
  if (durationMs < 0) return { durationMs: null, stale: false };
  if (durationMs > MAX_RUN_DURATION_MS) return { durationMs: null, stale: true };
  return { durationMs, stale: false };
}

function runNote(note: string | null) {
  const clean = note?.trim().replace(/\s+/g, " ") ?? "";
  if (!clean) return null;
  return clean.length > 200 ? `${clean.slice(0, 200)}...` : clean;
}

function runUsage(run: Pick<Ping, "model" | "inputTokens" | "outputTokens" | "estimatedUsd" | "usageModel" | "usageInputTokens" | "usageOutputTokens" | "usageEstimatedUsd">) {
  const ownTokens = run.inputTokens !== null || run.outputTokens !== null;
  if (ownTokens) return { model: run.model, inputTokens: run.inputTokens, outputTokens: run.outputTokens, tokenValueUsd: run.estimatedUsd, usageSource: "ping" as const };
  const recovered = run.usageInputTokens !== undefined && run.usageInputTokens !== null;
  return recovered
    ? { model: run.model ?? run.usageModel ?? null, inputTokens: run.usageInputTokens ?? null, outputTokens: run.usageOutputTokens ?? null, tokenValueUsd: run.estimatedUsd ?? run.usageEstimatedUsd ?? null, usageSource: "session_logs" as const }
    : { model: run.model, inputTokens: null, outputTokens: null, tokenValueUsd: run.estimatedUsd, usageSource: run.estimatedUsd !== null ? "ping" as const : null };
}

export function buildFactoryPanel(jobs: Job[], pings: Ping[], usageRows: UsageRow[], nowMs = Date.now(), claims: Claim[] = []) {
  const byJob = new Map<string, Ping[]>();
  for (const ping of pings) {
    const list = byJob.get(ping.jobId) ?? [];
    list.push(ping);
    byJob.set(ping.jobId, list);
  }
  const usageByJob = new Map<string, UsageRow[]>();
  for (const row of usageRows) {
    const list = usageByJob.get(row.jobId) ?? [];
    list.push(row);
    usageByJob.set(row.jobId, list);
  }
  const groups = new Map<string, Job[]>();
  for (const job of jobs) {
    if (!job.factory) continue;
    const list = groups.get(job.factory) ?? [];
    list.push(job);
    groups.set(job.factory, list);
  }
  const factories = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([name, group]) => {
    const all: Ping[] = [];
    const factoryUsage: UsageRow[] = [];
    const stations = group.sort((a, b) => a.name.localeCompare(b.name)).map((job) => {
      const history = (byJob.get(job.id) ?? []).filter((ping) => ping.kind !== "start").sort((a, b) => runFinishedAt(b).getTime() - runFinishedAt(a).getTime()).slice(0, 20);
      all.push(...history);
      const stationUsage = usageByJob.get(job.id) ?? [];
      factoryUsage.push(...stationUsage);
      const passes = history.filter((ping) => ping.kind === "ok").length;
      const last = history[0];
      const finished = last ? runFinishedAt(last) : null;
      const lastDuration = last ? runDuration(last) : { durationMs: null, stale: false };
      const status = checkinStatus(job, nowMs);
      const held = status === "down" ? claimFor(claims, job.project) : null;
      const lastUsage = last ? runUsage(last) : null;
      return {
        id: job.id, name: job.name, project: job.project, status, nextDueAt: job.nextDueAt?.toISOString() ?? null,
        claim: held ? { agent: held.agent, at: held.at, until: held.until } : null,
        lastRun: last ? { status: last.kind, note: runNote(last.note), runId: last.runId, startedAt: last.startedAt?.toISOString() ?? null, finishedAt: finished?.toISOString() ?? null, durationMs: lastDuration.durationMs, ...(lastDuration.stale ? { durationNote: "start time looks stale" } : {}), model: lastUsage!.model, env: envOf(last.env), envLabel: envLabel(envOf(last.env)), inputTokens: lastUsage!.inputTokens, outputTokens: lastUsage!.outputTokens, tokenValueUsd: lastUsage!.tokenValueUsd, usageSource: lastUsage!.usageSource, metricName: job.metricName, metricValue: last.value } : null,
        recentRuns: history.map((ping) => ({
          status: ping.kind === "ok" ? "ok" as const : "fail" as const,
          at: runFinishedAt(ping).toISOString(),
          env: envOf(ping.env),
          model: runUsage(ping).model,
          metricValue: ping.value,
          tokenValueUsd: runUsage(ping).tokenValueUsd,
          durationMs: runDuration(ping).durationMs,
        })),
        last20Runs: history.length, passRate: history.length ? passes / history.length : null, last20ByEnv: recentByEnv(history), last20ByModel: recentByModel(history),
        metricTrend: history.filter((ping) => ping.value !== null).reverse().map((ping) => ({ at: runFinishedAt(ping).toISOString(), value: ping.value })),
        usage7d: usage(stationUsage),
      };
    });
    const last20 = all.sort((a, b) => runFinishedAt(b).getTime() - runFinishedAt(a).getTime()).slice(0, 20);
    const passes = last20.filter((ping) => ping.kind === "ok").length;
    return { name, last20Runs: last20.length, passRate: last20.length ? passes / last20.length : null, last20ByEnv: recentByEnv(last20), last20ByModel: recentByModel(last20), usage7d: usage(factoryUsage), stations };
  });
  return { factories };
}

/** Jobs, last 20 runs per station, and seven-day usage are separate user-scoped reads. */
export async function factoryPanelFor(userId: string, input: { factory?: unknown } = {}) {
  const { factory } = factoryOptions(input);
  const nowMs = Date.now();
  const db = getDb();
  const jobs = await db.select({ id: schema.checkinJobs.id, name: schema.checkinJobs.name, factory: schema.checkinJobs.factory, metricName: schema.checkinJobs.metricName, project: schema.checkinJobs.project, status: schema.checkinJobs.status, lastPingAt: schema.checkinJobs.lastPingAt, createdAt: schema.checkinJobs.createdAt, periodMinutes: schema.checkinJobs.periodMinutes, graceMinutes: schema.checkinJobs.graceMinutes, schedule: schema.checkinJobs.schedule, timeZone: schema.checkinJobs.timeZone, source: schema.checkinJobs.source, evidenceState: schema.checkinJobs.evidenceState, nextDueAt: schema.checkinJobs.nextDueAt })
    .from(schema.checkinJobs)
    .where(and(eq(schema.checkinJobs.userId, userId), isNotNull(schema.checkinJobs.factory), ...(factory ? [eq(schema.checkinJobs.factory, factory)] : [])))
    .orderBy(asc(schema.checkinJobs.factory), asc(schema.checkinJobs.name));
  if (!jobs.length) return { factories: [] };
  const { historyQuery, usageQuery } = factoryPanelQueries(db, jobs.map((job) => job.id), nowMs);
  const [pings, usageRows, claims] = await Promise.all([historyQuery, usageQuery, claimsFor(userId, nowMs)]);
  return buildFactoryPanel(jobs, pings, usageRows, nowMs, claims);
}

/** The same recovered usage row used by the factory panel and per-run export. */
function recoveredUsage(db: ReturnType<typeof getDb>, ping: typeof schema.checkinPings) {
  const u = schema.checkinPingUsage;
  return db.select({ model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens, estimatedUsd: u.estimatedUsd })
    .from(u).where(eq(u.pingId, ping.id)).orderBy(asc(u.createdAt), asc(u.id)).limit(1).as("recovered_usage");
}

export async function factoryRunsFor(userId: string, input: { days?: unknown; factory?: unknown } = {}) {
  const days = input.days == null ? 7 : typeof input.days === "number" ? input.days : typeof input.days === "string" && /^\d+$/.test(input.days) ? Number(input.days) : NaN;
  if (!Number.isInteger(days) || days < 1 || days > 7) throw new ApiError(400, "days", "days: integer from 1 to 7");
  const { factory } = factoryOptions(input);
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const db = getDb();
  const j = schema.checkinJobs;
  const p = schema.checkinPings;
  const recovered = recoveredUsage(db, p);
  const rows = await db.select({
    factory: j.factory, station: j.name, jobId: p.jobId, kind: p.kind, at: p.at,
    model: p.model, env: p.env, inputTokens: p.inputTokens, outputTokens: p.outputTokens,
    runId: p.runId, startedAt: p.startedAt, finishedAt: p.finishedAt, estimatedUsd: p.estimatedUsd,
    usageModel: recovered.model, usageInputTokens: recovered.inputTokens,
    usageOutputTokens: recovered.outputTokens, usageEstimatedUsd: recovered.estimatedUsd,
  }).from(p).innerJoin(j, eq(p.jobId, j.id)).leftJoinLateral(recovered, sql`true`)
    .where(and(eq(j.userId, userId), isNotNull(j.factory), ...(factory ? [eq(j.factory, factory)] : []), ne(p.kind, "start"),
      or(gte(p.finishedAt, since), and(isNull(p.finishedAt), gte(p.at, since))),
      or(lte(p.finishedAt, until), and(isNull(p.finishedAt), lte(p.at, until)))))
    .orderBy(desc(sql`coalesce(${p.finishedAt}, ${p.at})`), desc(p.id)).limit(2001);
  return {
    since: since.toISOString(), until: until.toISOString(), days,
    runs: rows.slice(0, 2000).map((row) => {
      const usage = runUsage(row);
      const env = envOf(row.env);
      return {
        factory: row.factory, station: row.station, jobId: row.jobId, runId: row.runId,
        result: row.kind === "ok" ? "pass" as const : "fail" as const,
        model: usage.model, env, envLabel: envLabel(env),
        inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
        totalTokens: usage.inputTokens === null && usage.outputTokens === null ? null : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
        tokenValueUsd: usage.tokenValueUsd, usageSource: usage.usageSource,
        startedAt: row.startedAt?.toISOString() ?? null, finishedAt: runFinishedAt(row).toISOString(),
        durationMs: runDuration(row).durationMs,
      };
    }),
    truncated: rows.length > 2000,
  };
}

export function factoryPanelQueries(db: ReturnType<typeof getDb>, ids: string[], nowMs: number) {
  const j = schema.checkinJobs;
  const p = schema.checkinPings;
  const recovered = recoveredUsage(db, p);
  const recent = db.select({ jobId: p.jobId, kind: p.kind, note: p.note, at: p.at, value: p.value, model: p.model, env: p.env, inputTokens: p.inputTokens, outputTokens: p.outputTokens, runId: p.runId, startedAt: p.startedAt, finishedAt: p.finishedAt, estimatedUsd: p.estimatedUsd,
    // Own names: "model" and the token columns exist on both the ping and its recovered usage, and Postgres rejects a repeated name in a subquery.
    usageModel: sql<string | null>`${recovered.model}`.as("usage_model"),
    usageInputTokens: sql<number | null>`${recovered.inputTokens}`.as("usage_input_tokens"),
    usageOutputTokens: sql<number | null>`${recovered.outputTokens}`.as("usage_output_tokens"),
    usageEstimatedUsd: sql<number | null>`${recovered.estimatedUsd}`.as("usage_estimated_usd") })
    .from(p).leftJoinLateral(recovered, sql`true`).where(and(eq(p.jobId, j.id), ne(p.kind, "start"))).orderBy(desc(sql`coalesce(${p.finishedAt}, ${p.at})`), desc(p.id)).limit(20).as("recent");
  const historyQuery = db.select({ jobId: recent.jobId, kind: recent.kind, note: recent.note, at: recent.at, value: recent.value, model: recent.model, env: recent.env, inputTokens: recent.inputTokens, outputTokens: recent.outputTokens, runId: recent.runId, startedAt: recent.startedAt, finishedAt: recent.finishedAt, estimatedUsd: recent.estimatedUsd,
    usageModel: recent.usageModel, usageInputTokens: recent.usageInputTokens, usageOutputTokens: recent.usageOutputTokens, usageEstimatedUsd: recent.usageEstimatedUsd })
    .from(j).innerJoinLateral(recent, sql`true`).where(inArray(j.id, ids));
  const ownTokens = sql`${p.inputTokens} is not null or ${p.outputTokens} is not null`;
  const base = db.select({ jobId: p.jobId, kind: p.kind, env: p.env,
    model: sql<string | null>`coalesce(${p.model}, ${recovered.model})`.as("model"),
    inputTokens: sql<number | null>`case when ${ownTokens} then ${p.inputTokens} else ${recovered.inputTokens} end`.as("input_tokens"),
    outputTokens: sql<number | null>`case when ${ownTokens} then ${p.outputTokens} else ${recovered.outputTokens} end`.as("output_tokens"),
    estimatedUsd: sql<number | null>`coalesce(${p.estimatedUsd}, case when not (${ownTokens}) then ${recovered.estimatedUsd} end)`.as("estimated_usd") })
    .from(p).leftJoinLateral(recovered, sql`true`)
    .where(and(inArray(p.jobId, ids), ne(p.kind, "start"), gte(p.at, new Date(nowMs - 7 * 86_400_000)))).as("usage_base");
  const usageQuery = db.select({ jobId: base.jobId, model: base.model, env: base.env,
    runs: sql<number>`count(*)::int`, passes: sql<number>`count(*) filter (where ${base.kind} = 'ok')::int`,
    reportedRuns: sql<number>`count(*) filter (where ${base.inputTokens} is not null or ${base.outputTokens} is not null or ${base.estimatedUsd} is not null)::int`,
    passingTokenValueRuns: sql<number>`count(*) filter (where ${base.kind} = 'ok' and ${base.estimatedUsd} is not null)::int`,
    inputTokens: sql<number | null>`sum(${base.inputTokens})::double precision`, outputTokens: sql<number | null>`sum(${base.outputTokens})::double precision`,
    tokenValueUsd: sql<number | null>`sum(${base.estimatedUsd})::double precision` })
    .from(base).groupBy(base.jobId, base.model, base.env);
  return { historyQuery, usageQuery };
}
