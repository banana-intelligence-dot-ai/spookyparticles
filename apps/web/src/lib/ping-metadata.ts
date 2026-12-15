import { cleanCount, cleanFactory, cleanMetricName, cleanModel, cleanShortString, cleanTokens, cleanValue, type PingMetadata } from "@/lib/checkins";

export type IgnoredPingField = { field: string; reason: string };
const accepted = new Set(["factory", "station", "status", "metric_name", "note", "count", "ok", "failed", "value", "metric_value", "model", "env", "input_tokens", "output_tokens", "run_id", "started_at", "finished_at", "estimated_usd", "trace_id"]);

export function isKnownPingField(key: string): boolean {
  return accepted.has(key);
}

function isoTime(raw: unknown): Date | null {
  if (typeof raw !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return null;
  const datePart = raw.slice(0, 10);
  const calendarDay = new Date(`${datePart}T00:00:00Z`);
  if (Number.isNaN(calendarDay.getTime()) || calendarDay.toISOString().slice(0, 10) !== datePart) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
}

function usd(raw: unknown): number | null {
  const value = cleanValue(raw);
  return value !== null && value >= 0 ? Number(value.toFixed(6)) : null;
}

/** Query values take precedence. Bad values are reported and do not block a valid JSON value. */
export function parsePingFields(query: URLSearchParams, body: Record<string, unknown> = {}, nowMs = Date.now()) {
  const ignored: IgnoredPingField[] = [];
  for (const key of query.keys()) if (!accepted.has(key)) ignored.push({ field: key, reason: key === "tokens" ? "use input_tokens and output_tokens" : "unknown field" });
  for (const key of Object.keys(body)) if (!accepted.has(key)) ignored.push({ field: key, reason: key === "tokens" ? "use input_tokens and output_tokens" : "unknown field" });
  const pick = <T>(key: string, parse: (raw: unknown) => T | null, reason: string): T | null => {
    const sources: unknown[] = [];
    if (query.has(key)) sources.push(query.get(key));
    if (Object.hasOwn(body, key)) sources.push(body[key]);
    for (const raw of sources) {
      const value = parse(raw);
      if (value !== null) return value;
      ignored.push({ field: key, reason });
    }
    return null;
  };
  const count = pick("count", cleanCount, "non-negative integer required");
  const okCount = pick("ok", (raw) => cleanCount(raw, 100_000), "whole number from 0 to 100000 required");
  const failedCount = pick("failed", (raw) => cleanCount(raw, 100_000), "whole number from 0 to 100000 required");
  const value = pick("value", cleanValue, "finite number required") ?? pick("metric_value", cleanValue, "finite number required");
  const labels = {
    factory: pick("factory", cleanFactory, "factory must be 1 to 60 characters"),
    metricName: pick("metric_name", cleanMetricName, "metric_name must be 1 to 60 characters"),
  };
  const metadata: PingMetadata = {
    model: pick("model", cleanModel, "model must be 1 to 100 characters"),
    env: pick("env", (raw) => typeof raw === "string" && ["dev", "prod"].includes(raw.trim().toLowerCase()) ? raw.trim().toLowerCase() as "dev" | "prod" : null, "use dev or prod"),
    inputTokens: pick("input_tokens", cleanTokens, "non-negative integer required"),
    outputTokens: pick("output_tokens", cleanTokens, "non-negative integer required"),
    runId: pick("run_id", (v) => cleanShortString(v, 100), "run_id must be 1 to 100 characters"),
    startedAt: pick("started_at", isoTime, "ISO time required"),
    finishedAt: pick("finished_at", isoTime, "ISO time required"),
    estimatedUsd: pick("estimated_usd", usd, "finite non-negative amount required"),
    traceId: pick("trace_id", (v) => cleanShortString(v, 200), "trace_id must be 1 to 200 characters"),
  };
  if (metadata.startedAt && metadata.startedAt.getTime() > (metadata.finishedAt?.getTime() ?? nowMs)) {
    metadata.startedAt = null;
    ignored.push({ field: "started_at", reason: "must be no later than finished_at" });
  }
  return { count, okCount, failedCount, value, metadata, labels, ignored };
}
