/** POST /api/v1/checkins: a fallback check's warnings ride on the 201, and a plain create is unchanged. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createJobFromBody } from "@/lib/checkin-create";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "user-1", label: "api_key:k1" }) }));
vi.mock("@/lib/checkin-create", () => ({ createJobFromBody: vi.fn() }));
vi.mock("@/lib/checkins", () => ({ listJobs: vi.fn(), parseStatusFilter: vi.fn() }));

const { POST } = await import("./route");
const post = () => POST(new Request("http://localhost/api/v1/checkins", { method: "POST", body: JSON.stringify({ name: "Nightly" }) }), undefined as never);
const WARNING = "a.yml is disabled on GitHub (disabled_manually). Enable it, or Spooky's fallback runs will fail to start.";

beforeEach(() => { vi.clearAllMocks(); });

describe("POST /api/v1/checkins warnings", () => {
  it("adds warnings to the 201 when the create reports some", async () => {
    vi.mocked(createJobFromBody).mockImplementation(async (_actor, _body, options) => { options?.onWarnings?.([WARNING]); return { id: "job-1" } as never; });
    const res = await post();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ job: { id: "job-1" }, warnings: [WARNING] });
  });
  it("leaves the response as it was when there is no warning", async () => {
    vi.mocked(createJobFromBody).mockImplementation(async (_actor, _body, options) => { options?.onWarnings?.([]); return { id: "job-1" } as never; });
    const res = await post();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ job: { id: "job-1" } });
  });
});

describe("POST /api/v1/checkins fallbackCheck", () => {
  it("carries the check result (actions and file only) when a fallback was checked", async () => {
    vi.mocked(createJobFromBody).mockImplementation(async (_actor, _body, options) => { options?.onCheck?.({ actions: "active", repo: "a/b", workflow: "w.yml", ref: "main", wouldRefuse: false, messages: ["x"] }); return { id: "job-1" } as never; });
    expect(await (await post()).json()).toEqual({ job: { id: "job-1" }, fallbackCheck: { actions: "active" } });
  });
});
