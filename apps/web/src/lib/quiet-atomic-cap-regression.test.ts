import { beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({
  appendAudit: vi.fn(),
  executed: [] as unknown[],
  quietInserts: 0,
  transactions: 0,
}));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", async (original) => ({ ...await original<typeof import("./audit")>(), appendAudit: mocks.appendAudit }));

import { setQuiet } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const row = (index: number) => ({
  id: `quiet-${index}`,
  userId: "owner-1",
  startsAt: new Date(`2026-12-02T${String(index).padStart(2, "0")}:00:00Z`),
  endsAt: new Date(`2026-12-02T${String(index + 1).padStart(2, "0")}:00:00Z`),
  reason: `Window ${index}`,
  createdAt: NOW,
  createdBy: "api_key:key-1",
  endedAt: null,
});

function sqlParams(value: unknown): unknown[] {
  if (typeof value === "string") return [value];
  if (!value || typeof value !== "object") return [];
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  if (Array.isArray(part.queryChunks)) return part.queryChunks.flatMap(sqlParams);
  return "value" in part && !Array.isArray(part.value) ? [part.value] : [];
}

function sqlText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  const own = Array.isArray(part.value) && part.value.every((item) => typeof item === "string") ? part.value.join("") : "";
  return own + (part.queryChunks ?? []).map(sqlText).join("");
}

function thenable<T extends object>(target: T, result: () => unknown) {
  return Object.assign(target, {
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
  });
}

function fakeDb() {
  const rows = Array.from({ length: 9 }, (_, index) => row(index));
  let transactionTail = Promise.resolve();
  const db = {
    select: vi.fn(() => {
      const query = thenable({ from: () => query, where: () => query }, () => [...rows]);
      return query;
    }),
    insert: vi.fn((table: unknown) => {
      let value: Record<string, unknown> = {};
      const query = {
        values: (next: Record<string, unknown>) => { value = next; return query; },
        returning: async () => {
          if (table !== schema.quietWindows) return [];
          const created = { id: `quiet-new-${mocks.quietInserts}`, ...value, createdAt: NOW, endedAt: null };
          mocks.quietInserts += 1;
          rows.push(created as never);
          return [created];
        },
      };
      return query;
    }),
    execute: vi.fn(async (statement: unknown) => {
      mocks.executed.push(statement);
      if (sqlText(statement).includes("insert into quiet_windows")) {
        if (rows.filter((item) => item.startsAt > NOW && !item.endedAt).length >= 10) return { rows: [] };
        const params = sqlParams(statement);
        const id = `quiet-new-${mocks.quietInserts}`;
        rows.push({ id, userId: actor.userId, startsAt: new Date(String(params[1])), endsAt: new Date(String(params[2])), reason: String(params[3]), createdAt: NOW, createdBy: actor.label, endedAt: null });
        mocks.quietInserts += 1;
        return { rows: [{ id }] };
      }
      return { rows: [] };
    }),
    transaction: vi.fn((run: (tx: unknown) => Promise<unknown>) => {
      mocks.transactions += 1;
      const result = transactionTail.then(() => run(db));
      transactionTail = result.then(() => undefined, () => undefined);
      return result;
    }),
  };
  return db;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.executed = [];
  mocks.quietInserts = 0;
  mocks.transactions = 0;
  vi.mocked(getDb).mockReturnValue(fakeDb() as never);
});

it("serializes concurrent inserts per user so only one request can take the tenth slot", async () => {
  const results = await Promise.allSettled([
    setQuiet(actor, { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z", reason: "First" }),
    setQuiet(actor, { start: "2026-12-01T13:00:00Z", end: "2026-12-01T15:00:00Z", reason: "Second" }),
  ]);

  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(results.filter((result) => result.status === "rejected")).toEqual([
    expect.objectContaining({ reason: expect.objectContaining({ status: 400 }) }),
  ]);
  expect(mocks.quietInserts).toBe(1);
  expect(mocks.transactions).toBeGreaterThan(0);
  expect(mocks.executed.some((statement) => sqlParams(statement).some((value) => String(value).includes("owner-1")))).toBe(true);
});
