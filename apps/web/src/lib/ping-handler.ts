/**
 * The check-in link's shared handler. GET or POST https://spookyparticles.com/api/ping/<token>
 *   ?status=ok (default) | start | fail, and an optional short note as the POST body or ?note=
 * Healthchecks-style endings work too, so backup and cron tools that already speak that format
 * can use the link as is: <link>/start, <link>/fail, and <link>/<exit code> (0 is ok, 1 to 255 fail).
 * The token is the only credential. Unknown tokens answer 200 with ok: false, so a probe
 * learns nothing. Never cached; the token is never logged.
 * If Spooky cannot save the check-in (database down), it answers 503 with Retry-After.
 * <link>/pause?until=<ISO time> keeps the job quiet until then; it records no check-in.
 * A job with a probe is run by Spooky itself: its link answers 409 spooky_runs_this_check and records nothing.
 */
import { connection } from "next/server";
import { cleanName, cleanPausedUntil, pauseJobByToken, recordPing, type PingKind } from "@/lib/checkins";
import { isKnownPingField, parsePingFields } from "@/lib/ping-metadata";
import { pingUnavailable } from "@/lib/ping-unavailable";
import { recordUnclaimedPing, unclaimedDisabled } from "@/lib/unclaimed-checkins";

const KINDS = new Set<string>(["ok", "start", "fail"]);
const MAX_BODY_BYTES = 4 * 1024;
/** The answer on any ending of a probe job's link (ping, /fail, /<code>, /pause, /stats): Spooky runs that check itself. */
export const PROBE_REFUSAL = JSON.stringify({ ok: false, reason: "spooky_runs_this_check", message: "Spooky runs this check itself; it takes no check-ins." });

/** Reads at most 4 KB of the body, then stops reading. `truncated` says the body was longer. */
async function readPingBody(req: Request): Promise<{ text: string; truncated: boolean }> {
  if (!req.body) return { text: "", truncated: false };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = MAX_BODY_BYTES - length;
    if (value.byteLength > room) {
      if (room > 0) chunks.push(value.subarray(0, room));
      length = MAX_BODY_BYTES;
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    length += value.byteLength;
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { text: new TextDecoder().decode(body), truncated };
}

/** Pure: what a healthchecks-style ending means. Null for an ending we do not know. */
export function pingSuffixKind(suffix: string): { kind: PingKind; note: string | null } | null {
  const s = suffix.toLowerCase();
  if (s === "start" || s === "fail") return { kind: s, note: null };
  if (/^\d{1,3}$/.test(s)) {
    const code = Number(s);
    if (code > 255) return null;
    return code === 0 ? { kind: "ok", note: null } : { kind: "fail", note: `exit code ${code}` };
  }
  return null;
}

export async function handlePing(req: Request, token: string, forced: { kind: PingKind; note: string | null } | null = null) {
  await connection();
  const url = new URL(req.url);
  let note = url.searchParams.get("note");
  let parsedBody: Record<string, unknown> = {};
  let bodyError: string | null = null;
  let rawBody = "";
  if (req.method === "POST") {
    try {
      const read = await readPingBody(req);
      const body = read.text.trim();
      const isJson = req.headers.get("content-type")?.includes("application/json") ?? false;
      if (read.truncated && isJson) bodyError = "body over 4 KB";
      else {
        rawBody = body;
        if (body && isJson) {
          const json = JSON.parse(body) as unknown;
          if (json && typeof json === "object" && !Array.isArray(json)) parsedBody = json as Record<string, unknown>;
          else bodyError = "JSON object required";
        } else if (!note && body) note = body.slice(0, 2_000);
      }
    } catch { bodyError = "invalid JSON"; }
  }
  const statusRaw = url.searchParams.get("status") ?? parsedBody.status ?? "ok";
  const status = typeof statusRaw === "string" ? statusRaw.toLowerCase() : "";
  const kind: PingKind = forced?.kind ?? (KINDS.has(status) ? status as PingKind : "ok");
  const { count, okCount, failedCount, value, metadata, labels, ignored } = parsePingFields(url.searchParams, parsedBody);
  if (!note && rawBody && req.headers.get("content-type")?.includes("application/json")) {
    if (Object.keys(parsedBody).some(isKnownPingField)) {
      if (typeof parsedBody.note === "string") note = parsedBody.note.slice(0, 2_000);
    } else {
      note = rawBody.slice(0, 2_000);
    }
  }
  note = note ?? forced?.note ?? null;
  if (bodyError) ignored.push({ field: "body", reason: bodyError });
  if (!KINDS.has(status)) ignored.push({ field: "status", reason: "use ok, start, or fail" });
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  let r: Awaited<ReturnType<typeof recordPing>>;
  try {
    r = okCount === null && failedCount === null
      ? await recordPing(token, kind, note, Date.now(), count, value, metadata, labels)
      : await recordPing(token, kind, note, Date.now(), count, value, metadata, labels, { ok: okCount, failed: failedCount });
    if (!r.ok && r.reason === "unknown" && !unclaimedDisabled()) {
      const unclaimed = await recordUnclaimedPing(token, kind, new Date(), { ok: okCount, failed: failedCount });
      if (unclaimed.ok) {
        const notKept = [...ignored];
        const add = (field: string) => notKept.push({ field, reason: "not kept for an unclaimed link" });
        const has = (fields: string[]) => fields.some((field) => url.searchParams.has(field) || Object.hasOwn(parsedBody, field));
        if (note !== null || has(["note"])) add("note");
        if (has(["count"])) add("count");
        if (has(["value", "metric_value"])) add("value");
        if (has(["factory", "metric_name", "station"])) add("labels");
        if (has(["model", "env", "input_tokens", "output_tokens", "run_id", "started_at", "finished_at", "estimated_usd", "trace_id"])) add("metadata");
        return new Response(JSON.stringify({ ok: true, job: unclaimed.name, status: "unclaimed", nextDueAt: null, recovered: false, ignored: notKept, claimed: false, pings: unclaimed.pings, expiresAt: unclaimed.expiresAt }), { status: 200, headers });
      }
      if (unclaimed.reason === "rate_limited") return new Response(JSON.stringify({ ok: false, reason: "rate_limited", retryAfterSeconds: unclaimed.retryAfterSeconds }), { status: 429, headers: { ...headers, "retry-after": String(unclaimed.retryAfterSeconds) } });
    }
  } catch (e) {
    return pingUnavailable(e, token, headers);
  }
  if (!r.ok && r.reason === "probe") return new Response(PROBE_REFUSAL, { status: 409, headers });
  if (!r.ok) return new Response(JSON.stringify({ ok: false, reason: r.reason, ignored }), { status: 200, headers });
  if (labels.factory !== null && labels.factory !== r.job.factory) ignored.push({ field: "factory", reason: `factory differs from this check-in (${r.job.factory ?? "none"}); the check-in's label is kept` });
  const station = url.searchParams.has("station") ? url.searchParams.get("station") : parsedBody.station;
  if (station !== undefined && (cleanName(station) ?? station) !== r.job.name) ignored.push({ field: "station", reason: `station differs from this check-in (${r.job.name}); the check-in's label is kept` });
  if (labels.metricName !== null && labels.metricName !== r.job.metricName) ignored.push({ field: "metric_name", reason: `metric_name differs from this check-in (${r.job.metricName ?? "none"}); the check-in's label is kept` });
  return new Response(JSON.stringify({ ok: true, job: r.job.name, status: r.job.status, nextDueAt: r.job.nextDueAt, recovered: r.recovered, ignored }), { status: 200, headers });
}

/** <link>/pause?until=<ISO time>: the job pauses itself. Same check as PATCH pausedUntil. Records no check-in. */
export async function handlePause(req: Request, token: string) {
  await connection();
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  // A missing until is checked like a bad one: the same validator, never null here.
  const until = cleanPausedUntil(new URL(req.url).searchParams.get("until") ?? undefined);
  if (!until.ok || !until.value) {
    return new Response(JSON.stringify({ ok: false, reason: "bad_until", message: until.ok ? "until: required" : until.message.replace(/^pausedUntil/, "until") }), { status: 400, headers });
  }
  let job: Awaited<ReturnType<typeof pauseJobByToken>>;
  try {
    job = await pauseJobByToken(token, until.value);
  } catch (e) {
    return pingUnavailable(e, token, headers);
  }
  if (job === "probe") return new Response(PROBE_REFUSAL, { status: 409, headers });
  if (!job) return new Response(JSON.stringify({ ok: false, reason: "unknown" }), { status: 404, headers });
  return new Response(JSON.stringify({ ok: true, job: job.name, status: job.status, pausedUntil: job.pausedUntil }), { status: 200, headers });
}
