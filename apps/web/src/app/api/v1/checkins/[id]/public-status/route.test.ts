import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  getJobPublicStatus: vi.fn(),
  setJobPublicStatus: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/public-job-status", () => ({
  getJobPublicStatus: mocks.getJobPublicStatus,
  setJobPublicStatus: mocks.setJobPublicStatus,
}));

import { GET, POST } from "./route";

const id = "11111111-2222-4333-8444-555555555555";
const context = { params: Promise.resolve({ id }) };
const actor = { userId: "user-1", label: "user:user-1", via: "session", scopes: ["read", "write"] };
const enabled = {
  on: true,
  badgeUrl: "https://spookyparticles.com/b/badge_slug_1234567890AB.svg",
  statusPageUrl: "https://spookyparticles.com/s/page_slug_1234567890ABC",
  markdown: "[![spooky is watching](https://spookyparticles.com/b/badge_slug_1234567890AB.svg)](https://spookyparticles.com/s/page_slug_1234567890ABC)\nThis repo is haunted by [Spooky](https://spookyparticles.com) 👻. If a job dies, the ghost knows.",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
});

it("reads and writes through the owner-scoped shared server functions", async () => {
  mocks.getJobPublicStatus.mockResolvedValue(enabled);
  const get = await GET(new Request(`https://spookyparticles.com/api/v1/checkins/${id}/public-status`), context);
  expect(await get.json()).toEqual(enabled);
  expect(mocks.getJobPublicStatus).toHaveBeenCalledWith(actor.userId, id);

  mocks.setJobPublicStatus.mockResolvedValue(enabled);
  const post = await POST(new Request(`https://spookyparticles.com/api/v1/checkins/${id}/public-status`, {
    method: "POST", body: JSON.stringify({ on: true }), headers: { "content-type": "application/json" },
  }), context);
  expect(await post.json()).toEqual(enabled);
  expect(mocks.requireActor).toHaveBeenLastCalledWith(expect.any(Request), "write");
  expect(mocks.setJobPublicStatus).toHaveBeenCalledWith(actor, id, true);
});

it("rejects a missing or non-boolean on field before persistence", async () => {
  for (const body of [{}, { on: "yes" }, { on: 1 }]) {
    const response = await POST(new Request(`https://spookyparticles.com/api/v1/checkins/${id}/public-status`, {
      method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
    }), context);
    expect(response.status).toBe(400);
  }
  expect(mocks.setJobPublicStatus).not.toHaveBeenCalled();
});

it("answers a malformed job id like a missing job", async () => {
  const badContext = { params: Promise.resolve({ id: "not-a-uuid" }) };
  const get = await GET(new Request("https://spookyparticles.com/api/v1/checkins/not-a-uuid/public-status"), badContext);
  const post = await POST(new Request("https://spookyparticles.com/api/v1/checkins/not-a-uuid/public-status", {
    method: "POST", body: JSON.stringify({ on: true }), headers: { "content-type": "application/json" },
  }), badContext);

  expect(get.status).toBe(404);
  expect(post.status).toBe(404);
  expect(await get.json()).toEqual({ error: { code: "not_found", message: "No such job" } });
  expect(await post.json()).toEqual({ error: { code: "not_found", message: "No such job" } });
  expect(mocks.getJobPublicStatus).not.toHaveBeenCalled();
  expect(mocks.setJobPublicStatus).not.toHaveBeenCalled();
});
