import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({
  appendAudit: vi.fn(),
  eventInserts: 0,
  quietInserts: 0,
  rows: [] as Record<string, unknown>[],
}));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", async (original) => ({ ...await original<typeof import("./audit")>(), appendAudit: mocks.appendAudit }));

import { setQuiet } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };

const row = (index: number) => ({
  id: `quiet-${index}`,
  userId: "owner-1",
  startsAt: new Date(`2026-12-01T${String(index + 13).padStart(2, "0")}:00:00Z`),
  endsAt: new Date(`2026-12-01T${String(index + 14).padStart(2, "0")}:00:00Z`),
  reason: `Window ${index}`,
  createdAt: NOW,
  createdBy: "api_key:key-1",
  endedAt: null,
});

function sqlText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  const own = Array.isArray(part.value) && part.value.every((item) => typeof item === "string") ? part.value.join("") : "";
  return own + (part.queryChunks ?? []).map(sqlText).join("");
}

function sqlParams(value: unknown): unknown[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(part.queryChunks)) return part.queryChunks.flatMap(sqlParams);
  return "value" in part && !Array.isArray(part.value) ? [part.value] : [];
}

function thenable<T extends object>(target: T, result: () => unknown) {
  return Object.assign(target, {
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
  });
}

function selectQuery() {
  const query = thenable({ from: () => query, where: () => query }, () => [...mocks.rows]);
  return query;
}

function insertQuery(table: unknown) {
  let value: Record<string, unknown> = {};
  const query = thenable({
    values: (next: Record<string, unknown>) => {
      value = next;
      if (table === schema.events) mocks.eventInserts += 1;
      return query;
    },
    returning: async () => {
      if (table !== schema.quietWindows) return [];
      const created = { id: "quiet-new", ...value, createdAt: NOW, endedAt: null };
      mocks.quietInserts += 1;
      mocks.rows.push(created);
      return [created];
    },
  }, () => []);
  return query;
}

function interactiveDb() {
  const db = {
    select: vi.fn(selectQuery),
    insert: vi.fn(insertQuery),
    execute: vi.fn(async (statement: unknown) => {
      if (!sqlText(statement).includes("insert into quiet_windows")) return { rows: [] };
      const params = sqlParams(statement);
      if (new Date(String(params[1])) > NOW && mocks.rows.filter((row) => row.startsAt instanceof Date && row.startsAt > NOW && !row.endedAt).length >= 10) return { rows: [] };
      mocks.quietInserts += 1;
      return { rows: [{ id: "quiet-new" }] };
    }),
    transaction: vi.fn((run: (tx: unknown) => Promise<unknown>) => run(db)),
  };
  return db;
}

function transactionDb(candidateStart: Date, candidateEnd: Date) {
  const db = {
    select: vi.fn(selectQuery),
    insert: vi.fn(insertQuery),
    execute: vi.fn(async (statement: unknown) => {
      const insertSql = sqlText(statement);
      if (!insertSql.includes("insert into quiet_windows")) return { rows: [] };
      const candidateIsUpcoming = candidateStart > NOW;
      const bypassesCapForNonUpcoming = /\bor\b/i.test(insertSql) || !/count\s*\(\s*\*\s*\)/i.test(insertSql);
      if (candidateIsUpcoming || !bypassesCapForNonUpcoming) return { rows: [] };
      mocks.quietInserts += 1;
      mocks.rows.push({
        id: "quiet-new",
        userId: actor.userId,
        startsAt: candidateStart,
        endsAt: candidateEnd,
        reason: "Starting now",
        createdAt: NOW,
        createdBy: actor.label,
        endedAt: null,
      });
      return { rows: [{ id: "quiet-new" }] };
    }),
    transaction: vi.fn((run: (tx: unknown) => Promise<unknown>) => run(db)),
  };
  return db;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.eventInserts = 0;
  mocks.quietInserts = 0;
  mocks.rows = Array.from({ length: 10 }, (_, index) => row(index));
});

afterEach(() => vi.useRealTimers());

function capError() {
  return expect.objectContaining({ status: 400, code: "too_many_quiet_windows" });
}

function expectNothingWritten() {
  expect(mocks.quietInserts).toBe(0);
  expect(mocks.eventInserts).toBe(0);
  expect(mocks.appendAudit).not.toHaveBeenCalled();
}

describe("interactive transaction", () => {
  beforeEach(() => vi.mocked(getDb).mockReturnValue(interactiveDb() as never));

  it("stores a window starting now when ten upcoming windows exist", async () => {
    await expect(setQuiet(actor, { start: "now", end: "2026-12-01T13:00:00Z", reason: "Starting now" })).resolves.toBeDefined();
    expect(mocks.quietInserts).toBe(1);
    expect(mocks.appendAudit).toHaveBeenCalledOnce();
  });

  it("rejects an eleventh future window without writing", async () => {
    await expect(setQuiet(actor, { start: "2026-12-01T23:00:00Z", end: "2026-12-02T00:00:00Z", reason: "Eleventh future window" })).rejects.toEqual(capError());
    expectNothingWritten();
  });
});

describe("SQL transaction", () => {
  it("stores a window starting now when ten upcoming windows exist", async () => {
    vi.mocked(getDb).mockReturnValue(transactionDb(NOW, new Date("2026-12-01T13:00:00Z")) as never);
    await expect(setQuiet(actor, { start: "now", end: "2026-12-01T13:00:00Z", reason: "Starting now" })).resolves.toBeDefined();
    expect(mocks.quietInserts).toBe(1);
    expect(mocks.appendAudit).toHaveBeenCalledOnce();
  });

  it("rejects an eleventh future window without writing", async () => {
    vi.mocked(getDb).mockReturnValue(transactionDb(new Date("2026-12-01T23:00:00Z"), new Date("2026-12-02T00:00:00Z")) as never);
    await expect(setQuiet(actor, { start: "2026-12-01T23:00:00Z", end: "2026-12-02T00:00:00Z", reason: "Eleventh future window" })).rejects.toEqual(capError());
    expectNothingWritten();
  });
});
