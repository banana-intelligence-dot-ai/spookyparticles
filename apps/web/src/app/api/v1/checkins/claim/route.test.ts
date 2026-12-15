import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ claimUnclaimed: vi.fn(), previewClaim: vi.fn(), requireActor: vi.fn() }));

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/unclaimed-checkins", async (original) => ({
  ...await original<typeof import("@/lib/unclaimed-checkins")>(),
  claimUnclaimed: mocks.claimUnclaimed,
  previewClaim: mocks.previewClaim,
}));

import { POST } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "");
});

it("kill switch: claim answers 503", async () => {
  vi.stubEnv("SP_UNCLAIMED_DISABLED", "1");
  const response = await POST(new Request("https://spookyparticles.com/api/v1/checkins/claim", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: "claim-code" }),
  }), undefined);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: { code: "disabled", message: "Unclaimed check-in links are turned off. Sign in and make check-ins with a key: https://spookyparticles.com/setup.md" } });
  expect(mocks.requireActor).not.toHaveBeenCalled();
  expect(mocks.previewClaim).not.toHaveBeenCalled();
  expect(mocks.claimUnclaimed).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});
