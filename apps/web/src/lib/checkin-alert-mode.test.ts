import { beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "./actor";
import { createJobFromBody } from "./checkin-create";
import { updateJobFromBody } from "./checkin-update";
import { createJob, updateJob } from "./checkins";

vi.mock("./checkins", async (original) => ({ ...await original<typeof import("./checkins")>(), createJob: vi.fn(), updateJob: vi.fn() }));
const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["write"] } as Actor;
const job = { id: "job-1", name: "Agent job", alertMode: "fixer_only" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createJob).mockResolvedValue(job as never);
  vi.mocked(updateJob).mockResolvedValue(job as never);
});

it("REST create accepts fixer_only and returns it", async () => {
  expect(await createJobFromBody(actor, { name: "Agent job", periodMinutes: 60, alertMode: "fixer_only" })).toEqual(job);
  expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ alertMode: "fixer_only" }));
});

it("REST update accepts fixer_only and returns it", async () => {
  expect(await updateJobFromBody(actor, "job-1", { alertMode: "fixer_only" })).toEqual(job);
  expect(updateJob).toHaveBeenCalledWith("user-1", "job-1", { alertMode: "fixer_only" }, "api_key:k1");
});

it("REST create and update reject loud with a clear 400", async () => {
  await expect(createJobFromBody(actor, { name: "Agent job", periodMinutes: 60, alertMode: "loud" })).rejects.toMatchObject({ status: 400, message: "alertMode: normal or fixer_only" });
  await expect(updateJobFromBody(actor, "job-1", { alertMode: "loud" })).rejects.toMatchObject({ status: 400, message: "alertMode: normal or fixer_only" });
  expect(createJob).not.toHaveBeenCalled();
  expect(updateJob).not.toHaveBeenCalled();
});
