import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { createUnclaimed } from "@/lib/unclaimed-checkins";

const mocks = vi.hoisted(() => ({
  createUnclaimed: vi.fn(),
  checkCreate: vi.fn((): { ok: true } | { ok: false; waitSeconds: number } => ({ ok: true })),
}));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));
vi.mock("@/lib/unclaimed-limits", async (original) => ({ ...await original<typeof import("@/lib/unclaimed-limits")>(), checkCreate: mocks.checkCreate }));
vi.mock("@/lib/unclaimed-checkins", async (original) => ({ ...await original<typeof import("@/lib/unclaimed-checkins")>(), createUnclaimed: mocks.createUnclaimed }));

import { POST } from "./route";

const at = new Date("2026-12-15T12:00:00.000Z");
const request = () => new Request("https://spookyparticles.com/api/v1/checkins/unclaimed", {
  method: "POST",
  headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.10" },
  body: JSON.stringify({ name: "Nightly backup", periodMinutes: 60, client: "codex" }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(at);
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "");
  mocks.checkCreate.mockReturnValue({ ok: true });
  mocks.createUnclaimed.mockResolvedValue({ token: "ping-token", claimCode: "claim-code", expiresAt: new Date(at.getTime() + 72 * 3_600_000) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("kill switch: SP_UNCLAIMED_DISABLED=1 answers 503 before any DB call", async () => {
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "1");
  const response = await POST(request(), undefined);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { code: "disabled" } });
  expect(getDb).not.toHaveBeenCalled();
  expect(createUnclaimed).not.toHaveBeenCalled();
  expect(mocks.checkCreate).not.toHaveBeenCalled();
});

it("missing flag means enabled", async () => {
  delete process.env.SP_UNCLAIMED_DISABLED;
  const response = await POST(request(), undefined);
  const body = await response.json();
  expect(response.status).toBe(201);
  expect(body.pingUrl).toContain("/api/ping/ping-token");
  expect(body.claimLink).toContain("/link?claim#claim-code");
  expect(Date.parse(body.expiresAt) - at.getTime()).toBe(72 * 3_600_000);
});

it("rate limited creation gives the limiter wait and setup next step", async () => {
  mocks.checkCreate.mockReturnValue({ ok: false, waitSeconds: 720 });
  const response = await POST(request(), undefined);
  const body = await response.json();
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe(String(body.error.retryAfterSeconds));
  expect(body.error).toMatchObject({ code: "rate_limited", retryAfterSeconds: 720 });
  expect(body.error.message).toContain("Try again in 12 minutes");
  expect(body.error.message).toContain("setup-full.md");
});

it("busy creation gives a five-minute retry and setup next step", async () => {
  mocks.createUnclaimed.mockResolvedValue("cap");
  const response = await POST(request(), undefined);
  const body = await response.json();
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("300");
  expect(body.error).toMatchObject({ code: "busy", retryAfterSeconds: 300 });
  expect(body.error.message).toContain("setup-full.md");
});
