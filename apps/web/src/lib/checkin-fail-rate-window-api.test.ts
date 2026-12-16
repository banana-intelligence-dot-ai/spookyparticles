import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";
import { getDb } from "@/db";
import { createJobFromBody } from "./checkin-create";
import { updateJobFromBody } from "./checkin-update";
import { createJob, listJobs, updateJob } from "./checkins";
import { openApiDocument } from "./discovery/openapi";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", async (orig) => ({ ...await orig<typeof import("@/lib/checkins")>(), createJob: vi.fn(), updateJob: vi.fn(), getJob: vi.fn() }));
vi.mock("@/lib/analytics/usage", async (orig) => ({ ...await orig<typeof import("@/lib/analytics/usage")>(), recordUsage: vi.fn() }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));

const actor = { userId: "user-1", label: "api_key:k1" } as unknown as Actor;
const rejection = async (run: () => Promise<unknown>) => run().then(() => null, (e: { status?: number; code?: string }) => ({ status: e.status, code: e.code }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createJob).mockResolvedValue({ id: "j1" } as never);
  vi.mocked(updateJob).mockResolvedValue({ id: "j1" } as never);
});

describe("failRateWindow through the shared create and update paths", () => {
  it("create accepts ping and 24h and passes them on", async () => {
    await createJobFromBody(actor, { name: "Daily batch", periodMinutes: 1440, failRateWindow: "ping" });
    expect(createJob).toHaveBeenLastCalledWith(expect.objectContaining({ failRateWindow: "ping" }));
    await createJobFromBody(actor, { name: "Daily batch", periodMinutes: 1440, failRateWindow: "24h" });
    expect(createJob).toHaveBeenLastCalledWith(expect.objectContaining({ failRateWindow: "24h" }));
    await createJobFromBody(actor, { name: "Daily batch", periodMinutes: 1440 });
    expect(createJob).toHaveBeenLastCalledWith(expect.objectContaining({ failRateWindow: "24h" }));
  });

  it("create rejects anything else with 400 fail_rate_window", async () => {
    for (const bad of ["hour", "", null, 24, true]) {
      expect(await rejection(() => createJobFromBody(actor, { name: "Daily batch", periodMinutes: 1440, failRateWindow: bad }))).toEqual({ status: 400, code: "fail_rate_window" });
    }
    expect(createJob).not.toHaveBeenCalled();
  });

  it("update accepts ping and 24h and rejects hour with 400 fail_rate_window", async () => {
    await updateJobFromBody(actor, "j1", { failRateWindow: "ping" });
    expect(updateJob).toHaveBeenLastCalledWith("user-1", "j1", expect.objectContaining({ failRateWindow: "ping" }), expect.anything());
    await updateJobFromBody(actor, "j1", { failRateWindow: "24h" });
    expect(updateJob).toHaveBeenLastCalledWith("user-1", "j1", expect.objectContaining({ failRateWindow: "24h" }), expect.anything());
    vi.mocked(updateJob).mockClear();
    expect(await rejection(() => updateJobFromBody(actor, "j1", { failRateWindow: "hour" }))).toEqual({ status: 400, code: "fail_rate_window" });
    expect(updateJob).not.toHaveBeenCalled();
  });

  it("update leaves the window alone when the field is absent", async () => {
    await updateJobFromBody(actor, "j1", { failRateThreshold: 20 });
    expect(vi.mocked(updateJob).mock.calls[0][2]).not.toHaveProperty("failRateWindow");
  });
});

describe("failRateWindow in the job view", () => {
  const stored = (failRateWindow: string | null, id: string) => ({
    id, userId: "user-1", name: id, factory: null, metricName: null, token: "t", periodMinutes: 60, graceMinutes: 10, project: null, owner: null,
    alertMode: null, maxRunMinutes: null, minCount: null, failRateThreshold: 10, failRateMinAttempts: 5, failRateBreached: false, failRateBreachedAt: null,
    failRateReason: null, failRateWindow, lastOk: null, lastFailed: null, valueMode: "total", valueCap: null, valueReset: null, dailyThreshold: null, milestone: null,
    source: "manual", externalRef: null, path: null, schedule: null, timeZone: null, probe: null, evidenceState: null, status: "up", lastPingAt: null,
    lastPingKind: null, lastNote: null, nextDueAt: null, missCount: 0, pausedUntil: null, fallback: null, createdAt: new Date(), updatedAt: new Date(),
  });

  it("shows null as 24h and ping as ping", async () => {
    const rows = [stored(null, "a"), stored("24h", "b"), stored("ping", "c")];
    vi.mocked(getDb).mockReturnValue({ select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([]), { orderBy: async () => rows, groupBy: async () => [] }) }) }) } as never);
    const views = await listJobs("user-1");
    expect(Object.fromEntries(views.map((v) => [v.name, v.failRateWindow]))).toEqual({ a: "24h", b: "24h", c: "ping" });
  });

  it("is documented in the OpenAPI create and update bodies", () => {
    const text = JSON.stringify(openApiDocument);
    expect(text.match(/"failRateWindow"/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
