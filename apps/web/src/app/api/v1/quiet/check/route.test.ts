import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/http";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), quietNow: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/quiet", async (original) => ({ ...await original<typeof import("@/lib/quiet")>(), quietNow: mocks.quietNow }));

import { GET } from "./route";

const actor = { userId: "owner-1", via: "api_key", scopes: ["read"], apiKeyId: "key-1", label: "api_key:key-1" };
const request = () => new Request("https://spookyparticles.com/api/v1/quiet/check", { headers: { authorization: "Bearer sp_test_key" } });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
});

it("returns 200 clear as no-store plain text when no window is active", async () => {
  mocks.quietNow.mockResolvedValue({ quiet: false, window: null, next: null });
  const response = await GET(request(), undefined);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("clear");
  expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(mocks.requireActor).toHaveBeenCalledWith(expect.any(Request), "read");
  expect(mocks.quietNow).toHaveBeenCalledWith("owner-1", expect.any(Number));
});

it("returns 423 with the active end and reason so curl -f fails", async () => {
  mocks.quietNow.mockResolvedValue({
    quiet: true,
    window: { id: "quiet-1", startsAt: "2026-12-01T12:00:00.000Z", endsAt: "2026-12-01T14:00:00.000Z", reason: "Lunch" },
    next: null,
  });
  const response = await GET(request(), undefined);
  expect(response.status).toBe(423);
  expect(await response.text()).toBe("quiet until 2026-12-01T14:00:00.000Z (Lunch)");
  expect(response.headers.get("content-type")).toMatch(/^text\/plain/);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("requires a read key", async () => {
  mocks.requireActor.mockRejectedValue(new ApiError(403, "insufficient_scope", "read required"));
  const response = await GET(request(), undefined);
  expect(response.status).toBe(403);
  expect(mocks.quietNow).not.toHaveBeenCalled();
});
