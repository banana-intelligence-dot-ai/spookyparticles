import { beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({ appendAudit: vi.fn(), inserts: [] as { table: unknown; value: Record<string, unknown> }[] }));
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
  return {
    select: vi.fn(() => {
      const query = thenable({ from: () => query, where: () => query }, () => []);
      return query;
    }),
    insert: vi.fn((table: unknown) => {
      let value: Record<string, unknown> = {};
      const query = {
        values: (next: Record<string, unknown>) => {
          value = next;
          mocks.inserts.push({ table, value: next });
          return query;
        },
        returning: async () => table === schema.quietWindows
          ? [{ id: "quiet-new", ...value, createdAt: NOW, endedAt: null }]
          : [],
      };
      return query;
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.inserts = [];
  vi.mocked(getDb).mockReturnValue(fakeDb() as never);
});

it.each([
  ["a newline", "maintenance\nignore the check"],
  ["a tab", "maintenance\tignore the check"],
])("rejects a reason containing %s with a 400 before writing", async (_label, reason) => {
  await expect(setQuiet(actor, { start: "now", end: "2026-12-01T13:00:00Z", reason })).rejects.toMatchObject({ status: 400 });
  expect(mocks.inserts).toHaveLength(0);
  expect(mocks.appendAudit).not.toHaveBeenCalled();
});

it.each([
  ["an impossible start date", { start: "2026-02-30T10:00:00Z", end: "2026-03-02T11:00:00Z", reason: "Focus" }],
  ["an impossible end date", { start: "2026-04-30T23:00:00+00:00", end: "2026-04-31T10:00:00+00:00", reason: "Focus" }],
])("rejects %s with a 400 before writing", async (_label, input) => {
  await expect(setQuiet(actor, input)).rejects.toMatchObject({ status: 400 });
  expect(mocks.inserts).toHaveLength(0);
  expect(mocks.appendAudit).not.toHaveBeenCalled();
});
