import { expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { recordPing } from "./checkins";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://x.test" }));

it("stores model and tokens beside the run value", async () => {
  const now = new Date("2026-11-30T12:00:00.000Z");
  const job = { id: "job-1", userId: "owner-1", name: "Writer", factory: "News", token: "secret", status: "up", source: "manual", evidenceState: null, lastPingAt: now, lastPingKind: "ok", lastNote: null, nextDueAt: now, missCount: 0, periodMinutes: 60, graceMinutes: 10, maxRunMinutes: null, minCount: null, valueCap: null, dailyThreshold: null, milestone: null, valueMode: "total", valueReset: null, project: null, owner: null, schedule: null, timeZone: null, probe: null, path: null, createdAt: now };
  const inserted = vi.fn();
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [job] }) }) }),
    insert: () => ({ values: inserted }),
    update: () => ({ set: () => ({ where: () => ({ returning: async () => [job] }) }) }),
  };
  vi.mocked(getDb).mockReturnValue(db as never);
  const result = await recordPing("secret", "ok", null, now.getTime(), null, 42, { model: "gpt-6.1+mini", inputTokens: 1200, outputTokens: 200, runId: "run-1", traceId: "opaque" });
  expect(result.ok).toBe(true);
  expect(inserted).toHaveBeenCalledWith(expect.objectContaining({ jobId: "job-1", value: 42, model: "gpt-6.1+mini", inputTokens: 1200, outputTokens: 200, runId: "run-1", traceId: "opaque" }));
});
