import { beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { appendAudit } from "@/lib/audit";
import { buildFactoryPanel } from "./factory-panel";
import { recordPing } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://x.test" }));

const now = new Date("2026-11-30T12:00:00.000Z");
const base = {
  id: "job-1", userId: "owner-1", name: "Writer", factory: null, metricName: null, token: "secret", status: "new",
  source: "manual", evidenceState: null, lastPingAt: null, lastPingKind: null, lastNote: null, nextDueAt: null,
  missCount: 0, periodMinutes: 60, graceMinutes: 10, maxRunMinutes: null, minCount: null, valueCap: null,
  dailyThreshold: null, milestone: null, valueMode: "total", valueReset: null, project: null, owner: null,
  schedule: null, timeZone: null, probe: null, path: null, createdAt: now, updatedAt: now,
};

let row: Record<string, unknown>;
let updates: Record<string, unknown>[];
const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [row] }) }) }),
  insert: () => ({ values: async () => {} }),
  update: () => ({ set: (set: Record<string, unknown>) => ({ where: () => ({ returning: async () => {
    updates.push(set);
    Object.assign(row, set);
    return [row];
  } }) }) }),
};

beforeEach(() => {
  row = { ...base };
  updates = [];
  vi.clearAllMocks();
  vi.mocked(getDb).mockReturnValue(db as never);
});

it("labels an empty job on its first ping, audits each label, and groups it in the factory read", async () => {
  const first = await recordPing("secret", "ok", null, now.getTime(), null, null, {}, { factory: "News", metricName: "rank" });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  expect(first.job).toMatchObject({ factory: "News", metricName: "rank" });
  expect(appendAudit).toHaveBeenCalledTimes(2);
  expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ actor: "ping", userId: "owner-1", action: "checkin.labeled", target: "checkin:job-1", before: { factory: null }, after: { factory: "News" } }));
  expect(appendAudit).toHaveBeenCalledWith(expect.objectContaining({ actor: "ping", userId: "owner-1", action: "checkin.labeled", target: "checkin:job-1", before: { metricName: null }, after: { metricName: "rank" } }));
  expect(buildFactoryPanel([row as never], [], []).factories).toMatchObject([{ name: "News", stations: [{ name: "Writer" }] }]);

  const second = await recordPing("secret", "ok", null, now.getTime() + 60_000, null, null, {}, { factory: "Other", metricName: "score" });
  expect(second.ok && second.job).toMatchObject({ factory: "News", metricName: "rank" });
  expect(updates.filter((set) => Object.hasOwn(set, "factory") || Object.hasOwn(set, "metricName"))).toHaveLength(2);
  expect(appendAudit).toHaveBeenCalledTimes(2);
});
