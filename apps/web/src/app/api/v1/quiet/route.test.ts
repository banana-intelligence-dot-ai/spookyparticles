import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  quietNow: vi.fn(),
  setQuiet: vi.fn(),
  endQuiet: vi.fn(),
}));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/quiet", async (original) => ({
  ...await original<typeof import("@/lib/quiet")>(),
  quietNow: mocks.quietNow,
  setQuiet: mocks.setQuiet,
  endQuiet: mocks.endQuiet,
}));

import { DELETE, GET, POST } from "./route";

const actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const url = "https://spookyparticles.com/api/v1/quiet";
const window = { id: "quiet-1", startsAt: "2026-12-01T12:00:00.000Z", endsAt: "2026-12-01T14:00:00.000Z", reason: "Lunch" };
const request = (method = "GET", body?: unknown, raw?: string) => new Request(url, {
  method,
  headers: { authorization: "Bearer sp_test_key", ...(method === "GET" ? {} : { "content-type": "application/json" }) },
  ...(method === "GET" ? {} : { body: raw ?? JSON.stringify(body) }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
});

describe("GET /api/v1/quiet", () => {
  it("uses the read scope and returns quietNow unchanged", async () => {
    const expected = { quiet: false, window: null, next: window };
    mocks.quietNow.mockResolvedValue(expected);
    const response = await GET(request(), undefined);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(expected);
    expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "read");
    expect(mocks.quietNow).toHaveBeenCalledWith("owner-1", expect.any(Number));
  });

  it("requires a valid read key", async () => {
    mocks.requireActor.mockRejectedValue(new ApiError(403, "insufficient_scope", "read required"));
    const response = await GET(request(), undefined);
    expect(response.status).toBe(403);
    expect(mocks.quietNow).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/quiet", () => {
  it("uses the write scope and returns setQuiet unchanged", async () => {
    const input = { start: "now", end: "2026-12-01T14:00:00Z", reason: "Lunch" };
    const expected = { quiet: true, window, next: null };
    mocks.setQuiet.mockResolvedValue(expected);
    const response = await POST(request("POST", input), undefined);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
    expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "write");
    expect(mocks.setQuiet).toHaveBeenCalledWith(actor, input);
  });

  it("returns 400 for malformed JSON or rejected input", async () => {
    mocks.setQuiet.mockRejectedValue(new ApiError(400, "bad_quiet_window", "Bad quiet window"));
    expect((await POST(request("POST", null, "{bad"), undefined)).status).toBe(400);
    expect((await POST(request("POST", { reason: "Missing times" }), undefined)).status).toBe(400);
  });

  it("refuses a read-only key before setting a window", async () => {
    mocks.requireActor.mockRejectedValue(new ApiError(403, "insufficient_scope", "write required"));
    expect((await POST(request("POST", { start: "now", end: "2026-12-01T14:00:00Z", reason: "Lunch" }), undefined)).status).toBe(403);
    expect(mocks.setQuiet).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/v1/quiet", () => {
  it("uses the write scope and returns endQuiet unchanged", async () => {
    const expected = { quiet: false, window: null, next: null };
    mocks.endQuiet.mockResolvedValue(expected);
    const response = await DELETE(request("DELETE", { id: "quiet-1" }), undefined);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
    expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "write");
    expect(mocks.endQuiet).toHaveBeenCalledWith(actor, { id: "quiet-1" });
  });

  it("returns 400 for a missing id and refuses a read-only key", async () => {
    mocks.endQuiet.mockRejectedValueOnce(new ApiError(400, "id_required", "id required"));
    expect((await DELETE(request("DELETE", {}), undefined)).status).toBe(400);
    mocks.requireActor.mockRejectedValue(new ApiError(403, "insufficient_scope", "write required"));
    expect((await DELETE(request("DELETE", { id: "quiet-1" }), undefined)).status).toBe(403);
  });
});
