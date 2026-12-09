import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/http";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  linkCheckFor: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: (...args: unknown[]) => mocks.requireActor(...args) }));
vi.mock("@/lib/link-check", async (original) => ({
  ...await original<typeof import("@/lib/link-check")>(),
  linkCheckFor: mocks.linkCheckFor,
}));

import { toolsFor } from "@/lib/mcp/tools";
import { GET } from "./route";

const actor = { userId: "owner-1", scopes: ["read"], via: "api_key", label: "read key" } as Actor;
const input = { url: "https://example.com/preview", expectText: "Build 54" };
const answer = {
  url: input.url,
  status: 200,
  state: "shows",
  summary: 'https://example.com/preview answers 200 and shows "Build 54".',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
  mocks.linkCheckFor.mockResolvedValue(answer);
});

describe("GET /api/v1/link-check", () => {
  it("uses a read key and returns the same check handler offered over MCP", async () => {
    const request = new Request(`https://spooky.test/api/v1/link-check?url=${encodeURIComponent(input.url)}&expectText=${encodeURIComponent(input.expectText)}`);
    const response = await GET(request, undefined);
    const rest = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requireActor).toHaveBeenCalledWith(request, "read");
    expect(rest).toEqual(answer);
    expect(toolsFor(actor)).toHaveProperty("link_check");
    expect(mocks.linkCheckFor).toHaveBeenCalledOnce();
    expect(mocks.linkCheckFor).toHaveBeenCalledWith("owner-1", input);
  });

  it("returns 400 for bad input without running the check", async () => {
    const response = await GET(new Request(`https://spooky.test/api/v1/link-check?url=${encodeURIComponent(input.url)}`), undefined);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "bad_request", message: expect.stringContaining("expectText") } });
    expect(mocks.linkCheckFor).not.toHaveBeenCalled();
  });

  it("returns 401 without a signed-in user or read key", async () => {
    mocks.requireActor.mockRejectedValue(new ApiError(401, "unauthenticated", "Sign in or send an API key"));

    const response = await GET(new Request(`https://spooky.test/api/v1/link-check?url=${encodeURIComponent(input.url)}&expectText=Build+54`), undefined);

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: "unauthenticated", message: "Sign in or send an API key" } });
    expect(mocks.linkCheckFor).not.toHaveBeenCalled();
  });
});
