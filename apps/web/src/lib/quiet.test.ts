import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import type { Actor } from "./actor";

const mocks = vi.hoisted(() => ({
  appendAudit: vi.fn(),
  rows: [] as Record<string, unknown>[],
  selectWhere: undefined as unknown,
  inserts: [] as { table: unknown; value: Record<string, unknown> }[],
  updates: [] as { table: unknown; patch: Record<string, unknown>; where?: unknown }[],
  updateRows: [] as Record<string, unknown>[],
  deletes: vi.fn(),
}));

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("./audit", async (original) => ({ ...await original<typeof import("./audit")>(), appendAudit: mocks.appendAudit }));

import { endQuiet, quietNow, setQuiet } from "./quiet";

const NOW = new Date("2026-12-01T12:00:00.000Z");
const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const date = (value: string) => new Date(value);
const row = (id: string, startsAt: string, endsAt: string, reason: string, endedAt: string | null = null) => ({
  id,
  userId: "owner-1",
  startsAt: date(startsAt),
  endsAt: date(endsAt),
  reason,
  createdAt: date("2026-12-01T08:00:00.000Z"),
  createdBy: "api_key:key-1",
  endedAt: endedAt ? date(endedAt) : null,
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
    execute: () => Promise.resolve(result()),
  });
}

function fakeDb() {
  const db = {
    select: vi.fn(() => {
      const query = thenable({
        from: () => query,
        where: (condition: unknown) => { mocks.selectWhere = condition; return query; },
        orderBy: () => query,
        limit: () => query,
      }, () => mocks.rows);
      return query;
    }),
    insert: vi.fn((table: unknown) => {
      let value: Record<string, unknown> = {};
      const query = thenable({
        values: (next: Record<string, unknown>) => {
          value = next;
          mocks.inserts.push({ table, value: next });
          return query;
        },
        returning: async () => table === schema.quietWindows
          ? [{ id: "quiet-new", ...value, createdAt: NOW, endedAt: null }]
          : [],
      }, () => []);
      return query;
    }),
    update: vi.fn((table: unknown) => {
      const update = { table, patch: {} as Record<string, unknown>, where: undefined as unknown };
      const query = thenable({
        set: (patch: Record<string, unknown>) => { update.patch = patch; mocks.updates.push(update); return query; },
        where: (condition: unknown) => { update.where = condition; return query; },
        returning: async () => mocks.updateRows,
      }, () => mocks.updateRows);
      return query;
    }),
    delete: mocks.deletes,
    execute: async (statement: unknown) => {
      if (!sqlText(statement).includes("insert into quiet_windows")) return { rows: [] };
      const params = sqlParams(statement);
      const startsAt = new Date(String(params[1]));
      if (startsAt > NOW && mocks.rows.filter((item) => item.startsAt instanceof Date && item.startsAt > NOW && !item.endedAt).length >= 10) return { rows: [] };
      const value = { id: "quiet-new", userId: actor.userId, startsAt, endsAt: new Date(String(params[2])), reason: String(params[3]), createdBy: String(params[4]), createdAt: NOW, endedAt: null };
      mocks.inserts.push({ table: schema.quietWindows, value });
      mocks.rows.push(value);
      return { rows: [{ id: "quiet-new" }] };
    },
    transaction: async (run: (tx: unknown) => unknown) => run(db),
  };
  return db;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.clearAllMocks();
  mocks.rows = [];
  mocks.selectWhere = undefined;
  mocks.inserts = [];
  mocks.updates = [];
  mocks.updateRows = [];
  vi.mocked(getDb).mockReturnValue(fakeDb() as never);
});

afterEach(() => vi.useRealTimers());

describe("quietNow", () => {
  it("returns clear with no windows", async () => {
    expect(await quietNow("owner-1", NOW.getTime())).toEqual({ quiet: false, window: null, next: null });
  });

  it("returns the active window and the next upcoming window, with only public fields", async () => {
    mocks.rows = [
      row("passed", "2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z", "Old work"),
      row("ended", "2026-12-01T10:00:00Z", "2026-12-01T14:00:00Z", "Ended early", "2026-12-01T11:00:00Z"),
      row("active", "2026-12-01T11:00:00Z", "2026-12-01T13:00:00Z", "Lunch"),
      row("next", "2026-12-01T15:00:00Z", "2026-12-01T16:00:00Z", "Appointment"),
    ];

    expect(await quietNow("owner-1", NOW.getTime())).toEqual({
      quiet: true,
      window: { id: "active", startsAt: "2026-12-01T11:00:00.000Z", endsAt: "2026-12-01T13:00:00.000Z", reason: "Lunch" },
      next: { id: "next", startsAt: "2026-12-01T15:00:00.000Z", endsAt: "2026-12-01T16:00:00.000Z", reason: "Appointment" },
    });
  });

  it("does not treat passed or early-ended windows as active or upcoming", async () => {
    mocks.rows = [
      row("passed", "2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z", "Passed"),
      row("ended-active", "2026-12-01T11:00:00Z", "2026-12-01T14:00:00Z", "Ended", "2026-12-01T11:30:00Z"),
      row("ended-upcoming", "2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z", "Cancelled", "2026-12-01T11:30:00Z"),
    ];
    expect(await quietNow("owner-1", NOW.getTime())).toEqual({ quiet: false, window: null, next: null });
  });

  it("includes the start instant and excludes the end instant", async () => {
    mocks.rows = [row("starts-now", "2026-12-01T12:00:00Z", "2026-12-01T13:00:00Z", "Starting")];
    expect((await quietNow("owner-1", NOW.getTime())).window?.id).toBe("starts-now");
    mocks.rows = [row("ends-now", "2026-12-01T11:00:00Z", "2026-12-01T12:00:00Z", "Ending")];
    expect(await quietNow("owner-1", NOW.getTime())).toEqual({ quiet: false, window: null, next: null });
  });

  it("scopes its database read to the requested user", async () => {
    await quietNow("owner-1", NOW.getTime());
    expect(sqlParams(mocks.selectWhere)).toContain("owner-1");
  });
});

describe("setQuiet", () => {
  it.each([
    ["an end before start", { start: "2026-12-01T14:00:00Z", end: "2026-12-01T13:00:00Z", reason: "Focus" }],
    ["a window over 12 hours", { start: "2026-12-01T12:00:00Z", end: "2026-12-02T00:00:01Z", reason: "Focus" }],
    ["a start over 7 days ahead", { start: "2026-12-08T12:00:01Z", end: "2026-12-08T13:00:00Z", reason: "Focus" }],
    ["a missing reason", { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z" }],
    ["a blank reason", { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z", reason: "   " }],
    ["a reason over 120 characters", { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z", reason: "x".repeat(121) }],
    ["a start without an offset", { start: "2026-12-01T13:00:00", end: "2026-12-01T14:00:00Z", reason: "Focus" }],
    ["an end without an offset", { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00", reason: "Focus" }],
  ])("rejects %s with a 400 before writing", async (_label, input) => {
    await expect(setQuiet(actor, input as never)).rejects.toMatchObject({ status: 400 });
    expect(mocks.inserts).toHaveLength(0);
    expect(mocks.appendAudit).not.toHaveBeenCalled();
  });

  it("rejects an eleventh upcoming window", async () => {
    mocks.rows = Array.from({ length: 10 }, (_, index) => row(
      `q-${index}`,
      `2026-12-02T${String(index).padStart(2, "0")}:00:00Z`,
      `2026-12-02T${String(index + 1).padStart(2, "0")}:00:00Z`,
      `Window ${index}`,
    ));
    await expect(setQuiet(actor, { start: "2026-12-01T13:00:00Z", end: "2026-12-01T14:00:00Z", reason: "One more" })).rejects.toMatchObject({ status: 400 });
    expect(mocks.inserts).toHaveLength(0);
  });

  it("stores a trimmed window and appends an event and audit line", async () => {
    await setQuiet(actor, { start: "now", end: "2026-12-01T18:00:00Z", reason: " maintenance " });

    const created = mocks.inserts.find((item) => item.table === schema.quietWindows);
    expect(created?.value).toMatchObject({
      userId: "owner-1",
      startsAt: NOW,
      endsAt: date("2026-12-01T18:00:00Z"),
      reason: "maintenance",
      createdBy: "api_key:key-1",
    });
    expect(Object.keys(created?.value ?? {}).every((key) => ["id", "userId", "startsAt", "endsAt", "reason", "createdAt", "createdBy", "endedAt"].includes(key))).toBe(true);
    const event = mocks.inserts.find((item) => item.table === schema.events);
    expect(event?.value).toMatchObject({ userId: "owner-1", name: expect.stringMatching(/^quiet\./) });
    expect(mocks.appendAudit).toHaveBeenCalledWith(expect.objectContaining({ actor: "api_key:key-1", userId: "owner-1", action: expect.stringMatching(/^quiet\./), target: expect.stringContaining("quiet-new") }));
    expect(mocks.deletes).not.toHaveBeenCalled();
  });
});

describe("endQuiet", () => {
  it("sets ended_at on the caller's upcoming window without deleting it", async () => {
    const upcoming = row("quiet-1", "2026-12-01T13:00:00Z", "2026-12-01T14:00:00Z", "School pickup");
    mocks.rows = [upcoming];
    mocks.updateRows = [{ ...upcoming, endedAt: NOW }];

    await endQuiet(actor, { id: "quiet-1" });

    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0]).toMatchObject({ table: schema.quietWindows, patch: { endedAt: NOW } });
    expect(sqlParams(mocks.updates[0].where)).toEqual(expect.arrayContaining(["quiet-1", "owner-1"]));
    expect(mocks.deletes).not.toHaveBeenCalled();
    expect(mocks.inserts.find((item) => item.table === schema.events)?.value).toMatchObject({ userId: "owner-1", name: expect.stringMatching(/^quiet\./) });
    expect(mocks.appendAudit).toHaveBeenCalledWith(expect.objectContaining({ actor: "api_key:key-1", userId: "owner-1", action: expect.stringMatching(/^quiet\./), target: expect.stringContaining("quiet-1") }));
  });

  it("cannot end another user's window", async () => {
    mocks.updateRows = [];
    await endQuiet(actor, { id: "other-window" }).catch(() => undefined);
    expect(sqlParams(mocks.updates[0]?.where)).toEqual(expect.arrayContaining(["other-window", "owner-1"]));
    expect(mocks.inserts.find((item) => item.table === schema.events)).toBeUndefined();
    expect(mocks.appendAudit).not.toHaveBeenCalled();
    expect(mocks.deletes).not.toHaveBeenCalled();
  });
});
