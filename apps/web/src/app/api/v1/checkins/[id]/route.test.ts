/** PATCH /api/v1/checkins/[id]: a fallback check's warnings ride on the 200, and a plain update is unchanged. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { updateJobFromBody } from "@/lib/checkin-update";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "user-1", label: "api_key:k1" }) }));
vi.mock("@/lib/checkin-update", () => ({ updateJobFromBody: vi.fn() }));
vi.mock("@/lib/checkins", () => ({ deleteJob: vi.fn(), getJob: vi.fn(), recentPings: vi.fn() }));

const { PATCH } = await import("./route");
const patch = () => PATCH(new Request("http://localhost/api/v1/checkins/job-1", { method: "PATCH", body: JSON.stringify({ fallback: null }) }), { params: Promise.resolve({ id: "job-1" }) });
const WARNING = "a.yml is disabled on GitHub (disabled_manually). Enable it, or Spooky's fallback runs will fail to start.";

beforeEach(() => { vi.clearAllMocks(); });

describe("PATCH /api/v1/checkins/[id] warnings", () => {
  it("adds warnings to the 200 when the update reports some", async () => {
    vi.mocked(updateJobFromBody).mockImplementation(async (_actor, _id, _body, onWarnings) => { onWarnings?.([WARNING]); return { id: "job-1" } as never; });
    const res = await patch();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: { id: "job-1" }, warnings: [WARNING] });
  });
  it("leaves the response as it was when there is no warning", async () => {
    vi.mocked(updateJobFromBody).mockResolvedValue({ id: "job-1" } as never);
    const res = await patch();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ job: { id: "job-1" } });
  });
});

describe("PATCH /api/v1/checkins/[id] fallbackCheck", () => {
  it("carries the check result (actions and file only) when a fallback was checked", async () => {
    vi.mocked(updateJobFromBody).mockImplementation(async (_actor, _id, _body, _w, onCheck) => { onCheck?.({ actions: "not_installed", repo: "a/b", workflow: "w.yml", ref: "main", wouldRefuse: true, messages: ["x"] }); return { id: "job-1" } as never; });
    expect(await (await patch()).json()).toEqual({ job: { id: "job-1" }, fallbackCheck: { actions: "not_installed" } });
  });
});
