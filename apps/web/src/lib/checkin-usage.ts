import { and, desc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";
import { auditInsert } from "@/lib/audit";
import { cleanModel, cleanTokens } from "@/lib/checkins";
import { tokenValueUsdForModels } from "@/lib/extract/pricing";
import { runFinishedAt } from "@/lib/factory-panel";
import { ApiError } from "@/lib/api-error";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_REF = /^[0-9a-f]{64}$/;
const SOURCES = ["claude", "codex"] as const;
export const RUN_USAGE_MATCHES = ["run_id", "title", "scheduled_task"] as const;

export type RunUsageModel = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type RunUsageInput = RunUsageModel & {
  pingId: string;
  source: (typeof SOURCES)[number];
  matchedBy: (typeof RUN_USAGE_MATCHES)[number];
  models?: RunUsageModel[];
  sessionRef: string;
};

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && allowed.includes(value as T) ? value as T : null;
}

/** The exact append-only report accepted by REST and MCP. */
export function runUsageInput(body: unknown): RunUsageInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "body", "Send a usage report object");
  const row = body as Record<string, unknown>;
  const allowed = new Set(["pingId", "source", "matchedBy", "model", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "models", "sessionRef"]);
  if (Object.keys(row).some((key) => !allowed.has(key))) throw new ApiError(400, "body", "Unexpected usage report field");
  const pingId = typeof row.pingId === "string" && UUID.test(row.pingId) ? row.pingId : null;
  if (!pingId) throw new ApiError(400, "pingId", "pingId must be a UUID");
  const source = oneOf(row.source, SOURCES);
  if (!source) throw new ApiError(400, "source", "source must be claude or codex");
  const matchedBy = oneOf(row.matchedBy, RUN_USAGE_MATCHES);
  if (!matchedBy) throw new ApiError(400, "matchedBy", "matchedBy must be run_id, title, or scheduled_task");
  const model = cleanModel(row.model);
  if (!model) throw new ApiError(400, "model", "model must be 1 to 100 plain characters");
  const tokens = Object.fromEntries((["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const).map((key) => {
    const value = cleanTokens(row[key]);
    if (value === null) throw new ApiError(400, key, `${key} must be a non-negative whole number`);
    return [key, value];
  })) as Pick<RunUsageInput, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">;
  let models: RunUsageModel[] | undefined;
  if (row.models !== undefined) {
    if (!Array.isArray(row.models) || row.models.length === 0) throw new ApiError(400, "models", "models must be a non-empty array");
    const seen = new Set<string>();
    models = row.models.map((item, index) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw new ApiError(400, "models", `models[${index}] must be an object`);
      const part = item as Record<string, unknown>;
      const modelAllowed = new Set(["model", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"]);
      if (Object.keys(part).some((key) => !modelAllowed.has(key))) throw new ApiError(400, "models", `models[${index}] has an unexpected field`);
      const itemModel = cleanModel(part.model);
      if (!itemModel) throw new ApiError(400, "models", `models[${index}].model must be 1 to 100 plain characters`);
      if (seen.has(itemModel)) throw new ApiError(400, "models", "models must contain each model once");
      seen.add(itemModel);
      const itemTokens = Object.fromEntries((["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const).map((key) => {
        const value = cleanTokens(part[key]);
        if (value === null) throw new ApiError(400, "models", `models[${index}].${key} must be a non-negative whole number`);
        return [key, value];
      })) as Omit<RunUsageModel, "model">;
      return { model: itemModel, ...itemTokens };
    });
    for (const key of ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const) {
      if (models.reduce((sum, item) => sum + item[key], 0) !== tokens[key]) throw new ApiError(400, "models", "models totals must equal the report totals");
    }
  }
  const sessionRef = typeof row.sessionRef === "string" && SESSION_REF.test(row.sessionRef) ? row.sessionRef : null;
  if (!sessionRef) throw new ApiError(400, "sessionRef", "sessionRef must be a lowercase SHA-256 hash");
  return { pingId, source, matchedBy, model, ...tokens, ...(models ? { models } : {}), sessionRef };
}

export function missingRunUsageQuery(db: ReturnType<typeof getDb>, userId: string, nowMs: number) {
  const p = schema.checkinPings;
  const j = schema.checkinJobs;
  const u = schema.checkinPingUsage;
  const previousPing = alias(schema.checkinPings, "previous_finished_ping");
  const runFinish = sql<Date>`coalesce(${p.finishedAt}, ${p.at})`;
  const previousRunFinish = sql<Date>`coalesce(${previousPing.finishedAt}, ${previousPing.at})`;
  const previousFinished = db.select({ at: previousPing.at, finishedAt: previousPing.finishedAt })
    .from(previousPing)
    .where(and(
      eq(previousPing.jobId, p.jobId),
      inArray(previousPing.kind, ["ok", "fail"]),
      lt(previousRunFinish, runFinish),
    ))
    .orderBy(desc(previousRunFinish), desc(previousPing.id))
    .limit(1)
    .as("previous_finished");
  return db
    .select({ pingId: p.id, jobName: j.name, runId: p.runId, startedAt: p.startedAt, at: p.at, finishedAt: p.finishedAt, previousAt: previousFinished.at, previousFinishedAt: previousFinished.finishedAt, periodMinutes: j.periodMinutes })
    .from(p)
    .innerJoin(j, eq(p.jobId, j.id))
    .leftJoin(u, eq(u.pingId, p.id))
    .leftJoinLateral(previousFinished, sql`true`)
    .where(and(
      eq(j.userId, userId),
      inArray(p.kind, ["ok", "fail"]),
      gte(p.at, new Date(nowMs - 14 * 86_400_000)),
      isNull(p.inputTokens),
      isNull(p.outputTokens),
      isNull(u.id),
    ))
    .orderBy(desc(p.at), desc(p.id));
}

export async function missingRunUsage(userId: string, nowMs = Date.now()) {
  const rows = await missingRunUsageQuery(getDb(), userId, nowMs);
  return { runs: rows.map((row) => ({
    pingId: row.pingId,
    jobName: row.jobName,
    runId: row.runId,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: runFinishedAt(row).toISOString(),
    previousFinishedAt: row.previousAt ? runFinishedAt({ at: row.previousAt, finishedAt: row.previousFinishedAt }).toISOString() : null,
    periodMinutes: row.periodMinutes,
  })) };
}

function isUniqueViolation(error: unknown) {
  const row = error as { code?: unknown; cause?: { code?: unknown } } | null;
  return row?.code === "23505" || row?.cause?.code === "23505";
}

/** Inserts once, after proving the ping belongs to the caller. */
export async function reportRunUsage(actor: Actor, body: unknown) {
  const input = runUsageInput(body);
  const db = getDb();
  const [ping] = await db
    .select({ id: schema.checkinPings.id })
    .from(schema.checkinPings)
    .innerJoin(schema.checkinJobs, eq(schema.checkinPings.jobId, schema.checkinJobs.id))
    .where(and(eq(schema.checkinPings.id, input.pingId), eq(schema.checkinJobs.userId, actor.userId)))
    .limit(1);
  if (!ping) throw new ApiError(404, "ping_not_found", "Ping not found");
  const [duplicate] = await db.select({ id: schema.checkinPingUsage.id }).from(schema.checkinPingUsage)
    .where(and(eq(schema.checkinPingUsage.pingId, input.pingId), eq(schema.checkinPingUsage.source, input.source))).limit(1);
  if (duplicate) throw new ApiError(409, "usage_exists", "Usage was already reported for this ping and source");

  const estimatedUsd = tokenValueUsdForModels(input.models ?? [input]);
  const { models, ...storedInput } = input;
  const id = crypto.randomUUID();
  const createdAt = new Date();
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.checkinPingUsage).values({ id, ...storedInput, matchedBy: storedInput.matchedBy, estimatedUsd, createdAt });
      await auditInsert({
        actor: actor.label,
        userId: actor.userId,
        action: "checkin.usage_reported",
        target: `checkin_ping_usage:${id}`,
        after: { pingId: input.pingId, source: input.source, matchedBy: input.matchedBy, model: input.model },
      }, tx);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ApiError(409, "usage_exists", "Usage was already reported for this ping and source");
    throw error;
  }
  return { id, ...storedInput, ...(models ? { models } : {}), estimatedUsd, createdAt: createdAt.toISOString() };
}
