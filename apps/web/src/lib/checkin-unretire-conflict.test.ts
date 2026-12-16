/** Un-retiring a job whose cron another live job holds is a plain 409, not a 500. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example" }));

const { updateJob } = await import("./checkins");
const { ApiError } = await import("./api-error");

const retired = {
  id: "j1", userId: "u1", name: "site /api/a", token: "t", periodMinutes: 60, graceMinutes: 10, status: "retired", source: "manual", schedule: null, timeZone: null, lastPingAt: null, lastPingKind: null,
  missCount: 0, nextDueAt: null, createdAt: new Date("2026-11-01T00:00:00Z"), maxRunMinutes: null, alertMode: null, pausedUntil: null, fallback: null, vercelProjectId: "prj_1", path: "/api/a",
};
let failure: unknown;
const db = {
  select: () => ({ from: () => ({ where: () => ({ limit: async () => [retired] }) }) }),
  update: () => ({ set: () => ({ where: () => ({ returning: async () => { throw failure; } }) }) }),
};
beforeEach(() => vi.mocked(getDb).mockReturnValue(db as never));

describe("un-retire onto a cron another live job holds", () => {
  it.each([
    ["the driver's own error", Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })],
    ["the ORM's wrapped error", Object.assign(new Error("Failed query"), { cause: { code: "23505" } })],
  ])("answers 409 with a plain message (%s)", async (_name, error) => {
    failure = error;
    const err = await updateJob("u1", "j1", { retired: false }, "user:u1").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: "cron_already_watched" });
    expect(String(err.message)).toMatch(/already watches/);
  });

  it("leaves every other failure alone", async () => {
    failure = new Error("boom");
    await expect(updateJob("u1", "j1", { retired: false }, "user:u1")).rejects.toThrow("boom");
  });
});
