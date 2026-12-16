import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  getConnection: vi.fn(), getAccessToken: vi.fn(), startSync: vi.fn(),
  readVercelInstallMeta: vi.fn(), watchInstalledCrons: vi.fn(),
}));
vi.mock("@/lib/connections", () => ({ getConnection: m.getConnection, getAccessToken: m.getAccessToken }));
vi.mock("@/lib/sync", () => ({ startSync: m.startSync }));
vi.mock("@/lib/vercel-integration", () => ({ readVercelInstallMeta: m.readVercelInstallMeta }));
vi.mock("@/lib/first-run-rollout", () => ({ firstRunEnabledFor: async () => false }));
vi.mock("@/lib/vercel-install-checkins", () => ({ watchInstalledCrons: m.watchInstalledCrons }));

import { resyncConnection } from "./connection-resync";
import { ApiError } from "./api-error";

describe("connection resync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.getConnection.mockResolvedValue({ id: "c1", userId: "u1", provider: "vercel", status: "active", scopes: [] });
    m.getAccessToken.mockResolvedValue("opaque-token");
    m.readVercelInstallMeta.mockReturnValue({ teamId: "t1" });
    m.watchInstalledCrons.mockResolvedValue({ incomplete: false, capped: false });
    m.startSync.mockResolvedValue({ syncRunId: "run-1" });
  });

  it("checks ownership, rereads install crons and starts the shared sync", async () => {
    await expect(resyncConnection("u1", "c1", "user:u1")).resolves.toMatchObject({ syncRunId: "run-1", incomplete: false });
    expect(m.getConnection).toHaveBeenCalledWith("c1", "u1");
    expect(m.watchInstalledCrons).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", connectionId: "c1", teamId: "t1" }));
    expect(m.startSync).toHaveBeenCalledWith(expect.objectContaining({ id: "c1" }), "user:u1");
  });

  it("keeps a failed cron read incomplete while starting inventory sync", async () => {
    m.watchInstalledCrons.mockRejectedValue(new Error("provider unavailable"));
    await expect(resyncConnection("u1", "c1", "user:u1")).resolves.toMatchObject({ incomplete: true, capped: false });
    expect(m.startSync).toHaveBeenCalledOnce();
  });

  it("lets the result-page retry report a complete cron read while inventory sync is running", async () => {
    m.startSync.mockRejectedValue(new ApiError(409, "sync_running"));
    await expect(resyncConnection("u1", "c1", "user:u1", true)).resolves.toEqual({ syncRunning: true, incomplete: false, capped: false });
    await expect(resyncConnection("u1", "c1", "user:u1")).rejects.toMatchObject({ code: "sync_running" });
  });

  it("never reads another owner's or an inactive connection", async () => {
    m.getConnection.mockResolvedValueOnce(null);
    await expect(resyncConnection("u1", "c1", "user:u1")).rejects.toMatchObject({ status: 404 });
    m.getConnection.mockResolvedValueOnce({ provider: "vercel", status: "revoked", scopes: [] });
    await expect(resyncConnection("u1", "c1", "user:u1")).rejects.toMatchObject({ status: 409 });
    expect(m.watchInstalledCrons).not.toHaveBeenCalled();
    expect(m.startSync).not.toHaveBeenCalled();
  });
});
