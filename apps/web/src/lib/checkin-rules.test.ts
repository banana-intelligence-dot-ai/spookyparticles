import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ createJob: vi.fn(), updateJob: vi.fn() }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("./checkins")>(), createJob: m.createJob, updateJob: m.updateJob }));

import { createJobFromBody } from "./checkin-create";
import { updateJobFromBody } from "./checkin-update";
import type { Actor } from "./actor";

const actor = { userId: "user-1", label: "test", scopes: ["write"], via: "api_key" } as Actor;
beforeEach(() => { vi.clearAllMocks(); m.createJob.mockResolvedValue({ id: "job-1" }); m.updateJob.mockResolvedValue({ id: "job-1" }); });

it("accepts number rules through the shared create API", async () => {
  await createJobFromBody(actor, { name: "Daily installs", periodMinutes: 1440, mode: "count", cap: 100, resetText: "resets 4pm PT", dailyThreshold: 50, milestone: 10 });
  expect(m.createJob).toHaveBeenCalledWith(expect.objectContaining({ mode: "count", cap: 100, resetText: "resets 4pm PT", dailyThreshold: 50, milestone: 10 }));
  await expect(createJobFromBody(actor, { name: "Daily installs", periodMinutes: 1440, cap: "bad" })).rejects.toThrow("cap");
});

it("accepts and clears number rules through the shared update API", async () => {
  await updateJobFromBody(actor, "job-1", { mode: "total", cap: null, resetText: null, dailyThreshold: 50, milestone: 10 });
  expect(m.updateJob).toHaveBeenCalledWith("user-1", "job-1", { mode: "total", cap: null, resetText: null, dailyThreshold: 50, milestone: 10 }, "test");
  await expect(updateJobFromBody(actor, "job-1", { milestone: 0 })).rejects.toThrow("milestone");
});

it("validates fail rate settings through create and update APIs", async () => {
  await createJobFromBody(actor, { name: "Daily installs", periodMinutes: 1440, failRateThreshold: 25, failRateMinAttempts: 20 });
  expect(m.createJob).toHaveBeenLastCalledWith(expect.objectContaining({ failRateThreshold: 25, failRateMinAttempts: 20 }));
  await updateJobFromBody(actor, "job-1", { failRateThreshold: 15, failRateMinAttempts: 8 });
  expect(m.updateJob).toHaveBeenLastCalledWith("user-1", "job-1", { failRateThreshold: 15, failRateMinAttempts: 8 }, "test");
  for (const failRateThreshold of [0, 101, 10.5]) {
    await expect(createJobFromBody(actor, { name: "Daily installs", periodMinutes: 1440, failRateThreshold })).rejects.toThrow("failRateThreshold");
    await expect(updateJobFromBody(actor, "job-1", { failRateThreshold })).rejects.toThrow("failRateThreshold");
  }
  for (const failRateMinAttempts of [0, -1, 1.5]) {
    await expect(createJobFromBody(actor, { name: "Daily installs", periodMinutes: 1440, failRateMinAttempts })).rejects.toThrow("failRateMinAttempts");
    await expect(updateJobFromBody(actor, "job-1", { failRateMinAttempts })).rejects.toThrow("failRateMinAttempts");
  }
});

it("trims factory on create and update and rejects bad names", async () => {
  await createJobFromBody(actor, { name: "Writer", periodMinutes: 60, factory: "  Editorial  ", metricName: " rank " });
  expect(m.createJob).toHaveBeenCalledWith(expect.objectContaining({ factory: "Editorial", metricName: "rank" }));
  await updateJobFromBody(actor, "job-1", { factory: "  Research ", metricName: " listens " });
  expect(m.updateJob).toHaveBeenCalledWith("user-1", "job-1", { factory: "Research", metricName: "listens" }, "test");
  await updateJobFromBody(actor, "job-1", { factory: null });
  expect(m.updateJob).toHaveBeenCalledWith("user-1", "job-1", { factory: null }, "test");
  await updateJobFromBody(actor, "job-1", { metricName: null });
  expect(m.updateJob).toHaveBeenCalledWith("user-1", "job-1", { metricName: null }, "test");
  for (const metricName of [" ", "x".repeat(61), 12]) {
    await expect(createJobFromBody(actor, { name: "Writer", periodMinutes: 60, metricName })).rejects.toThrow("metricName");
    await expect(updateJobFromBody(actor, "job-1", { metricName })).rejects.toThrow("metricName");
  }
  for (const factory of [" ", "x".repeat(61), 12]) {
    await expect(createJobFromBody(actor, { name: "Writer", periodMinutes: 60, factory })).rejects.toThrow("factory");
    await expect(updateJobFromBody(actor, "job-1", { factory })).rejects.toThrow("factory");
  }
});
