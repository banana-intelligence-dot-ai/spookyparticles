import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({ appendAudit: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", async (original) => ({ ...await original<typeof import("./audit")>(), appendAudit: mocks.appendAudit }));

import { setQuiet } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const rows = [
  { startsAt: new Date("2026-12-01T11:00:00Z"), endsAt: new Date("2026-12-01T13:00:00Z"), endedAt: null },
  ...Array.from({ length: 9 }, (_, index) => ({
    startsAt: new Date(`2026-12-01T${String(index + 13).padStart(2, "0")}:00:00Z`),
    endsAt: new Date(`2026-12-01T${String(index + 14).padStart(2, "0")}:00:00Z`),
    endedAt: null,
  })),
];

function sqlText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const part = value as { queryChunks?: unknown[]; value?: unknown };
  const own = Array.isArray(part.value) && part.value.every((item) => typeof item === "string") ? part.value.join("") : "";
  return own + (part.queryChunks ?? []).map(sqlText).join("");
}

function fakeDb() {
  const db = {
    execute: vi.fn(async (statement: unknown) => {
      const insertSql = sqlText(statement);
      if (!insertSql.includes("insert into quiet_windows")) return { rows: [] };
      const countsOnlyFutureStarts = /\bstarts_at\s*>/.test(insertSql);
      const count = rows.filter((row) => !row.endedAt && (countsOnlyFutureStarts ? row.startsAt > NOW : row.endsAt > NOW)).length;
      return { rows: count < 10 ? [{ id: "quiet-new" }] : [] };
    }),
    transaction: vi.fn((run: (tx: unknown) => Promise<unknown>) => run(db)),
    insert: vi.fn(() => ({ values: async () => [] })),
    select: vi.fn(() => {
      const query = { from: () => query, where: async () => [] };
      return query;
    }),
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

it("allows a tenth future window when a separate active window also exists", async () => {
  await expect(setQuiet(actor, {
    start: "2026-12-01T23:00:00Z",
    end: "2026-12-02T00:00:00Z",
    reason: "Tenth future window",
  })).resolves.toBeDefined();
  expect(mocks.appendAudit).toHaveBeenCalledOnce();
});
