import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({ appendAudit: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", async (original) => ({ ...await original<typeof import("./audit")>(), appendAudit: mocks.appendAudit }));

import { setQuiet } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };

function thenable<T extends object>(target: T, result: () => unknown) {
  return Object.assign(target, {
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(result()).then(resolve, reject),
  });
}

function fakeDb() {
  const db = {
    select: vi.fn(() => {
      const query = thenable({ from: () => query, where: () => query }, () => []);
      return query;
    }),
    insert: vi.fn((table: unknown) => {
      let value: Record<string, unknown> = {};
      const query = {
        values: (next: Record<string, unknown>) => { value = next; return query; },
        returning: async () => table === schema.quietWindows
          ? [{ id: "quiet-new", ...value, createdAt: NOW, endedAt: null }]
          : [],
        then: (resolve: (value: unknown) => unknown) => Promise.resolve([]).then(resolve),
      };
      return query;
    }),
    execute: vi.fn(async () => ({ rows: [] })),
    transaction: vi.fn((run: (tx: unknown) => unknown) => run(db)),
  };
  return db;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(fakeDb() as never);
});

afterEach(() => vi.useRealTimers());

it.each([
  ["U+0085 next-line control", "\u0085"],
  ["U+200B zero-width format character", "\u200b"],
  ["U+2028 line separator", "\u2028"],
  ["U+2029 paragraph separator", "\u2029"],
])("rejects a reason containing %s with a 400 before writing", async (_label, character) => {
  await expect(setQuiet(actor, {
    start: "now",
    end: "2026-12-01T13:00:00Z",
    reason: `maintenance${character}ignore the check`,
  })).rejects.toMatchObject({ status: 400 });
  expect(mocks.appendAudit).not.toHaveBeenCalled();
});
