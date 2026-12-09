import { beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "./actor";
import { updateJobFromBody } from "./checkin-update";
import { createJobFromBody } from "./checkin-create";
import { alertModeInput } from "./checkin-alert-mode";
import { createJob, updateJob } from "./checkins";
import { toolsFor } from "./mcp/tools";

vi.mock("./checkins", async (original) => ({ ...await original<typeof import("./checkins")>(), createJob: vi.fn(), updateJob: vi.fn() }));
const actor = { userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["write"] } as Actor;
const job = { id: "job-1", name: "New check", alertMode: "log_only" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createJob).mockResolvedValue(job as never);
  vi.mocked(updateJob).mockResolvedValue(job as never);
});

it("accepts log_only as an alert mode", () => {
  expect(alertModeInput("log_only")).toBe("log_only");
});

it("PATCH accepts log_only and reads it back", async () => {
  expect(await updateJobFromBody(actor, "job-1", { alertMode: "log_only" })).toEqual(job);
  expect(updateJob).toHaveBeenCalledWith("user-1", "job-1", { alertMode: "log_only" }, "api_key:k1");
});

it("create accepts log_only", async () => {
  await createJobFromBody(actor, { name: "New check", periodMinutes: 60, alertMode: "log_only" });
  expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ alertMode: "log_only" }));
});

it("MCP create and update tools accept log_only", () => {
  const tools = toolsFor(actor) as Record<string, { validate?: (input: Record<string, unknown>) => string | null; inputSchema: { properties: Record<string, { enum?: string[] }> } }>;
  for (const [name, input] of [["create_job", { name: "New check", alertMode: "log_only" }], ["update_job", { job_id: "00000000-0000-4000-8000-000000000000", alertMode: "log_only" }]] as const) {
    expect(tools[name].inputSchema.properties.alertMode.enum).toContain("log_only");
    expect(tools[name].validate?.({ ...input })).toBeNull();
  }
});
