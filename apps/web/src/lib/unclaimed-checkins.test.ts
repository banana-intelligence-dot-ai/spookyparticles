import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableColumns } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "@/lib/actor";

const mocks = vi.hoisted(() => ({
  recordPing: vi.fn(),
  deliverToPerson: vi.fn(),
  pageGithub: vi.fn(),
  startFallback: vi.fn(),
  insertJobAlert: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/alerts/person", () => ({ deliverToPerson: mocks.deliverToPerson, markSuppressed: vi.fn() }));
vi.mock("@/lib/alerts/channels", () => ({ matchesProject: vi.fn(() => true) }));
vi.mock("@/lib/pager", () => ({ pageGithub: mocks.pageGithub, pagerEnabled: vi.fn(() => false) }));
vi.mock("@/lib/alerts/job-links", () => ({ retireUrl: vi.fn() }));
vi.mock("@/lib/alerts/job-alert", () => ({ insertJobAlert: mocks.insertJobAlert }));
vi.mock("@/lib/fallback", () => ({ markIncident: vi.fn(), startFallback: mocks.startFallback }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("@/lib/checkins")>(), recordPing: mocks.recordPing }));

import { handlePing } from "./ping-handler";
import {
  claimUnclaimed,
  claimUnclaimedSql,
  createUnclaimed,
  createUnclaimedSql,
  previewClaim,
  recordUnclaimedPing,
  recordUnclaimedPingSql,
  unclaimedAlarm,
} from "./unclaimed-checkins";
import { GLOBAL_LIVE_CAP, GLOBAL_PER_HOUR } from "./unclaimed-limits";

const now = new Date("2026-12-15T12:00:00.000Z");
const rawRow = (overrides: Record<string, unknown> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  token: "same-token",
  name: "Nightly backup",
  period_minutes: 60,
  grace_minutes: 10,
  schedule: null,
  time_zone: null,
  client: "codex",
  created_at: new Date(now.getTime() - 3_600_000),
  expires_at: new Date(now.getTime() + 48 * 3_600_000),
  ping_count: 2,
  day_pings: 2,
  day_started_at: new Date(now.getTime() - 3_600_000),
  last_ping_at: new Date(now.getTime() - 10_000),
  last_ping_kind: "ok",
  claimed_at: null,
  claimed_job_id: null,
  ...overrides,
});
const textOf = (statement: unknown) => JSON.stringify(statement).toLowerCase();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.recordPing.mockResolvedValue({ ok: false, reason: "unknown" });
});

it("unclaimed create: takes the advisory lock before the capped insert", async () => {
  const calls: string[] = [];
  const tx = { execute: vi.fn(async (statement: unknown) => {
    const kind = textOf(statement).includes("pg_advisory_xact_lock") ? "lock" : "insert";
    calls.push(kind);
    return { rows: kind === "insert" ? [{ id: "saved" }] : [] };
  }) };
  vi.mocked(getDb).mockReturnValue({ transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) } as never);
  await expect(createUnclaimed({ name: "Nightly backup", periodMinutes: 60 }, now)).resolves.not.toBe("cap");
  expect(calls).toEqual(["lock", "insert"]);
});

it("unclaimed create: capped insert counts live links against GLOBAL_LIVE_CAP and the hourly cap", () => {
  const statement = textOf(createUnclaimedSql({ token: "token", claimCodeHash: "hash", name: "Nightly", periodMinutes: 60, graceMinutes: 10, schedule: null, timeZone: null, client: null }, now, new Date(now.getTime() + 72 * 3_600_000)));
  expect(statement).toContain("claimed_at is null");
  expect(statement).toContain("expires_at");
  expect(statement).toContain(String(GLOBAL_LIVE_CAP));
  expect(statement).toContain(String(GLOBAL_PER_HOUR));
  expect(statement).toContain("created_at");
});

it("unclaimed schema stores nothing IP-derived", () => {
  const names = Object.values(getTableColumns(schema.unclaimedCheckins)).map((column) => column.name);
  expect(names).toContain("claim_code_hash");
  expect(names.filter((name) => name !== "claim_code_hash")).not.toEqual(expect.arrayContaining([expect.stringMatching(/ip|addr|network|block|hash_ip|user_agent|header|note|body|value|metadata/i)]));
});

it("unclaimed ping: second ping within 30 s answers rate_limited", async () => {
  const current = new Date();
  const execute = vi.fn().mockResolvedValue({ rows: [rawRow({ accepted: false, last_ping_at: new Date(current.getTime() - 10_000), expires_at: new Date(current.getTime() + 3_600_000) })] });
  vi.mocked(getDb).mockReturnValue({ execute } as never);
  const response = await handlePing(new Request("https://example.test/api/ping/same-token"), "same-token");
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("20");
  expect(await response.json()).toEqual({ ok: false, reason: "rate_limited", retryAfterSeconds: 20 });
  expect(execute).toHaveBeenCalledOnce();
  expect(textOf(recordUnclaimedPingSql("same-token", "ok", now))).toContain("2026-12-15t11:59:30.000z");
});

it("unclaimed ping: day cap of 100", async () => {
  const statement = textOf(recordUnclaimedPingSql("same-token", "ok", now));
  expect(statement).toContain("day_pings");
  expect(statement).toContain("100");
  const execute = vi.fn().mockResolvedValue({ rows: [rawRow({ accepted: false, day_pings: 100, last_ping_at: new Date(now.getTime() - 60_000) })] });
  vi.mocked(getDb).mockReturnValue({ execute } as never);
  const result = await recordUnclaimedPing("same-token", "ok", now);
  expect(result).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSeconds: 23 * 3600 });
});

it("unclaimed ping: accepted, refused and unknown each run exactly one statement", async () => {
  for (const rows of [
    [rawRow({ accepted: true, ping_count: 3, last_ping_at: now })],
    [rawRow({ accepted: false })],
    [],
  ]) {
    const execute = vi.fn().mockResolvedValue({ rows });
    vi.mocked(getDb).mockReturnValue({ execute } as never);
    await recordUnclaimedPing("same-token", "ok", now);
    expect(execute).toHaveBeenCalledOnce();
  }
});

it("unclaimed ping never imports or calls the alert path", async () => {
  const source = readFileSync(join(process.cwd(), "src/lib/unclaimed-checkins.ts"), "utf8");
  expect(source).not.toMatch(/from ["'][^"']*(?:alerts|notify|fallback|github-dispatch|agent-first|pager|digest)/i);
  const insert = vi.fn();
  vi.mocked(getDb).mockReturnValue({
    execute: vi.fn(async () => ({ rows: [rawRow({ accepted: true, ping_count: 3, last_ping_at: now, last_ping_kind: "fail" })] })),
    insert,
  } as never);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const response = await handlePing(new Request("https://example.test/api/ping/same-token?status=fail&ok=1&failed=9"), "same-token");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, claimed: false, pings: 3 });
  expect(mocks.deliverToPerson).not.toHaveBeenCalled();
  expect(mocks.pageGithub).not.toHaveBeenCalled();
  expect(mocks.startFallback).not.toHaveBeenCalled();
  expect(mocks.insertJobAlert).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
  const countSql = new PgDialect().sqlToQuery(recordUnclaimedPingSql("same-token", "fail", now, { ok: 1, failed: 9 }));
  expect(countSql.sql).toContain("ok_total = ok_total +");
  expect(countSql.sql).toContain("failed_total = failed_total +");
  expect(countSql.params).toEqual(expect.arrayContaining([1, 9]));
  vi.unstubAllGlobals();
});

it("unclaimed ping answer keeps status, nextDueAt and ignored", async () => {
  const execute = vi.fn(async () => ({ rows: [rawRow({ accepted: true, ping_count: 3, last_ping_at: now })] }));
  vi.mocked(getDb).mockReturnValue({ execute } as never);
  const response = await handlePing(new Request("https://example.test/api/ping/same-token?note=done&count=2&value=3&factory=Ops&model=gpt-6"), "same-token");
  expect(await response.json()).toEqual({
    ok: true,
    job: "Nightly backup",
    status: "unclaimed",
    nextDueAt: null,
    recovered: false,
    ignored: [
      { field: "note", reason: "not kept for an unclaimed link" },
      { field: "count", reason: "not kept for an unclaimed link" },
      { field: "value", reason: "not kept for an unclaimed link" },
      { field: "labels", reason: "not kept for an unclaimed link" },
      { field: "metadata", reason: "not kept for an unclaimed link" },
    ],
    claimed: false,
    pings: 3,
    expiresAt: rawRow().expires_at.toISOString(),
  });
});

it("kill switch: unclaimed ping answers unknown", async () => {
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "1");
  const response = await handlePing(new Request("https://example.test/api/ping/same-token"), "same-token");
  expect(await response.json()).toEqual({ ok: false, reason: "unknown", ignored: [] });
  expect(getDb).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it("MCP claim with the flag on is refused", async () => {
  // claim_checkin (src/lib/mcp/tools.ts) calls claimUnclaimed directly, so the switch lives there.
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "1");
  const who = { userId: "user-1", label: "api_key:k1", scopes: ["read", "write"] } as unknown as Actor;
  await expect(claimUnclaimed(who, "a".repeat(22), now)).rejects.toMatchObject({ status: 503, code: "disabled" });
  await expect(previewClaim(who, "a".repeat(22), now)).rejects.toMatchObject({ status: 503, code: "disabled" });
  expect(getDb).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

it("purgeExpiredUnclaimed deletes only unclaimed rows past expiry", () => {
  const source = readFileSync(join(process.cwd(), "src/lib/purge.ts"), "utf8");
  expect(source).toContain("isNull(schema.unclaimedCheckins.claimedAt)");
  expect(source).toContain("lte(schema.unclaimedCheckins.expiresAt, now)");
});

it("unclaimed alarm fails at 80% of the cap", () => {
  expect(unclaimedAlarm(3999).ok).toBe(true);
  expect(unclaimedAlarm(4000).ok).toBe(false);
});

function claimDb(claimedRows: Record<string, unknown>[], lookupRows: Record<string, unknown>[] = []) {
  const calls: string[] = [];
  let executes = 0;
  let jobValues: Record<string, unknown> | null = null;
  let auditValues: Record<string, unknown> | null = null;
  let pingValues: Record<string, unknown> | null = null;
  const tx = {
    execute: vi.fn(async (statement: unknown) => {
      executes += 1;
      const text = textOf(statement);
      if (text.includes("pg_advisory_xact_lock")) { calls.push("lock"); return { rows: [] }; }
      if (text.includes("update unclaimed_checkins")) { calls.push("claim"); return { rows: claimedRows }; }
      calls.push("lookup"); return { rows: lookupRows };
    }),
    insert: vi.fn((table: unknown) => ({ values: (values: Record<string, unknown>) => {
      if (table === schema.checkinJobs) {
        calls.push("job"); jobValues = values;
        return { returning: async () => [{ id: "22222222-2222-4222-8222-222222222222", name: values.name, token: values.token }] };
      }
      if (table === schema.checkinPings) {
        calls.push("ping"); pingValues = values;
        return Promise.resolve();
      }
      calls.push("audit"); auditValues = values;
      return Promise.resolve();
    } })),
    update: vi.fn(() => ({ set: () => ({ where: async () => { calls.push("link"); } }) })),
  };
  const db = { transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)) };
  vi.mocked(getDb).mockReturnValue(db as never);
  return { calls, tx, db, get jobValues() { return jobValues; }, get pingValues() { return pingValues; }, get auditValues() { return auditValues; }, get executes() { return executes; } };
}

it("claim while failing inserts the ping row and leaves status unset", async () => {
  const mocked = claimDb([rawRow({ last_ping_at: now, last_ping_kind: "fail" })]);
  const actor: Actor = { userId: "claim-user-1", via: "session", scopes: ["read", "write"], label: "user:claim-user-1" };
  const result = await claimUnclaimed(actor, "claim-code", now);
  expect(result).toMatchObject({ id: "22222222-2222-4222-8222-222222222222", pingUrl: expect.stringContaining("same-token") });
  expect(mocked.calls).toEqual(["lock", "claim", "job", "ping", "link", "audit"]);
  expect(mocked.db.transaction).toHaveBeenCalledTimes(1);
  expect(mocked.jobValues).toMatchObject({ token: "same-token" });
  expect(mocked.jobValues).not.toHaveProperty("status");
  expect(mocked.jobValues).not.toHaveProperty("lastPingAt");
  expect(mocked.jobValues).not.toHaveProperty("lastPingKind");
  expect(mocked.pingValues).toEqual({ jobId: "22222222-2222-4222-8222-222222222222", kind: "fail", note: null, count: null, value: null, at: now });
  expect(mocked.auditValues).toMatchObject({ action: "checkin.claimed", userId: "claim-user-1", after: { name: "Nightly backup", pings: 2 } });
});

it("claim clears the unclaimed row's name", () => {
  const query = new PgDialect().sqlToQuery(claimUnclaimedSql("user-1", "hash", now));
  expect(query.sql).toContain("claimed_by");
  expect(query.sql).toContain("name = ''");
  expect(query.sql).toContain("returning target.*");
});

it("preview of a claimed row returns only claimed true", async () => {
  const execute = vi.fn().mockResolvedValue({ rows: [rawRow({ name: "", claimed_at: now })] });
  vi.mocked(getDb).mockReturnValue({ execute } as never);
  const actor: Actor = { userId: "claim-preview-user", via: "session", scopes: ["read", "write"], label: "user:claim-preview-user" };
  await expect(previewClaim(actor, "claim-code", now)).resolves.toEqual({ claimed: true });
});

it("claim code length is checked in claim and preview as not_found", async () => {
  const actor: Actor = { userId: "claim-code-user", via: "session", scopes: ["read", "write"], label: "user:claim-code-user" };
  await expect(claimUnclaimed(actor, "", now)).rejects.toMatchObject({ status: 404, code: "not_found" });
  await expect(previewClaim(actor, "x".repeat(201), now)).rejects.toMatchObject({ status: 404, code: "not_found" });
  expect(getDb).not.toHaveBeenCalled();
});

it("claim: second claim answers already_claimed", async () => {
  claimDb([], [rawRow({ claimed_at: now })]);
  const actor: Actor = { userId: "claim-user-2", via: "session", scopes: ["read", "write"], label: "user:claim-user-2" };
  await expect(claimUnclaimed(actor, "claim-code", now)).rejects.toMatchObject({ status: 409, code: "already_claimed" });
});

it("claim: 11th try in an hour answers 429", async () => {
  const mocked = claimDb([], []);
  const actor: Actor = { userId: "claim-user-limit", via: "session", scopes: ["read", "write"], label: "user:claim-user-limit" };
  for (let i = 0; i < 10; i++) await expect(claimUnclaimed(actor, `bad-${i}`, now)).rejects.toMatchObject({ status: 404 });
  await expect(claimUnclaimed(actor, "bad-10", now)).rejects.toMatchObject({ status: 429, code: "rate_limited" });
  expect(mocked.db.transaction).toHaveBeenCalledTimes(10);
});
