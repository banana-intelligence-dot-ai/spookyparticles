import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  jobStatusByToken: vi.fn(),
  unclaimedStatusByToken: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/checkins", () => ({ jobStatusByToken: mocks.jobStatusByToken }));
vi.mock("@/lib/unclaimed-checkins", async (original) => ({
  ...await original<typeof import("@/lib/unclaimed-checkins")>(),
  unclaimedStatusByToken: mocks.unclaimedStatusByToken,
}));

import { GET } from "./route";

const call = () => GET(new Request("https://example.test/api/ping/token/status"), { params: Promise.resolve({ token: "token" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "");
  mocks.jobStatusByToken.mockResolvedValue(null);
  mocks.unclaimedStatusByToken.mockResolvedValue(null);
});

it("unclaimed status uses the JobStatusByLink keys plus claimed, pings, expiresAt", async () => {
  mocks.unclaimedStatusByToken.mockResolvedValue({
    name: "Nightly backup", owner: null, status: "unclaimed", lastCheckIn: "2026-12-15T12:00:00.000Z",
    lastResult: "ok", lastNote: null, nextDue: null, pausedUntil: null, claimed: false, pings: 2,
    expiresAt: "2026-12-18T12:00:00.000Z",
  });
  expect(await (await call()).json()).toEqual({
    ok: true, name: "Nightly backup", owner: null, status: "unclaimed", lastCheckIn: "2026-12-15T12:00:00.000Z",
    lastResult: "ok", lastNote: null, nextDue: null, pausedUntil: null, claimed: false, pings: 2,
    expiresAt: "2026-12-18T12:00:00.000Z",
  });
});

it("normal status adds claimed: true", async () => {
  mocks.jobStatusByToken.mockResolvedValue({
    name: "Nightly backup", owner: null, status: "up", lastCheckIn: null, lastResult: null,
    lastNote: null, nextDue: null, pausedUntil: null,
  });
  expect(await (await call()).json()).toEqual({
    ok: true, name: "Nightly backup", owner: null, status: "up", lastCheckIn: null, lastResult: null,
    lastNote: null, nextDue: null, pausedUntil: null, claimed: true,
  });
  expect(mocks.unclaimedStatusByToken).not.toHaveBeenCalled();
});

it("kill switch: unclaimed status answers unknown", async () => {
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "1");
  expect(await (await call()).json()).toEqual({ ok: false, reason: "unknown" });
  expect(mocks.unclaimedStatusByToken).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
