import { beforeEach, describe, expect, it, vi } from "vitest";

const { recordPing } = vi.hoisted(() => ({ recordPing: vi.fn() }));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("@/lib/checkins")>(), recordPing }));
vi.mock("@/lib/unclaimed-checkins", () => ({ recordUnclaimedPing: vi.fn(), unclaimedDisabled: vi.fn(() => true) }));

import { handlePing } from "./ping-handler";

beforeEach(() => {
  vi.clearAllMocks();
  recordPing.mockResolvedValue({
    ok: true,
    job: { name: "Nightly", status: "up", nextDueAt: null, factory: null, metricName: null },
    recovered: false,
  });
});

describe("ping body limit", () => {
  it("ignores an oversized streamed body but still records the ping", async () => {
    const body = JSON.stringify({ ok: 12, failed: 3, note: "x".repeat(4_096) });
    const response = await handlePing(new Request("https://example.test/api/ping/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    }), "token");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, ignored: [{ field: "body", reason: "body over 4 KB" }] });
    expect(recordPing).toHaveBeenCalledWith("token", "ok", null, expect.any(Number), null, null, expect.any(Object), expect.any(Object));
  });

  it("keeps a 2,000 character note from a 50 KB text body", async () => {
    const response = await handlePing(new Request("https://example.test/api/ping/token", { method: "POST", body: "x".repeat(50 * 1024) }), "token");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, ignored: [] });
    expect(recordPing.mock.calls[0][2]).toBe("x".repeat(2_000));
  });

  it("still reads only the first 4 KB of a text body that declares a bigger Content-Length", async () => {
    const response = await handlePing(new Request("https://example.test/api/ping/token", {
      method: "POST",
      headers: { "content-length": "99999", "content-type": "text/plain" },
      body: "y".repeat(5_000),
    }), "token");

    expect(response.status).toBe(200);
    expect(recordPing.mock.calls[0][2]).toBe("y".repeat(2_000));
  });

  it("ignores a 5 KB JSON body but still applies query counts", async () => {
    const response = await handlePing(new Request("https://example.test/api/ping/token?ok=12&failed=3", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ok: 1, failed: 1, note: "z".repeat(5_000) }),
    }), "token");

    expect(await response.json()).toMatchObject({ ok: true, ignored: [{ field: "body", reason: "body over 4 KB" }] });
    expect(recordPing.mock.calls[0][2]).toBeNull();
    expect(recordPing.mock.calls[0][8]).toEqual({ ok: 12, failed: 3 });
  });
});
