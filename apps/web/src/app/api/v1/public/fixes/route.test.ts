import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(async () => undefined),
  after: vi.fn<(callback: () => Promise<void>) => void>(),
  afterCallbacks: [] as (() => Promise<void>)[],
  publicFeed: vi.fn(async () => ({ fixes: [] })),
  recordUsage: vi.fn(async () => undefined),
  findApiKeyOwnerByHash: vi.fn(),
  track: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection, after: mocks.after }));
vi.mock("@/lib/public-fixes", () => ({ publicFeed: mocks.publicFeed }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: mocks.recordUsage }));
vi.mock("@/lib/api-keys", () => ({ findApiKeyOwnerByHash: mocks.findApiKeyOwnerByHash }));
vi.mock("@vercel/analytics/server", () => ({ track: mocks.track }));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterCallbacks.length = 0;
  mocks.after.mockImplementation((callback) => { mocks.afterCallbacks.push(callback); });
  vi.stubEnv("VERCEL_ENV", "production");
});

it("counts anonymously without reading Authorization or sending Vercel Analytics", async () => {
  const request = new Request("https://spookyparticles.com/api/v1/public/fixes", {
    headers: { authorization: "Bearer sp_must_never_be_read", "user-agent": "ClaudeBot/1.0" },
  });
  const getHeader = request.headers.get.bind(request.headers);
  const headerReads: string[] = [];
  vi.spyOn(request.headers, "get").mockImplementation((name) => {
    headerReads.push(name.toLowerCase());
    return getHeader(name);
  });

  const response = await GET(request, undefined);

  expect(response.status).toBe(200);
  expect(mocks.afterCallbacks).toHaveLength(1);
  await mocks.afterCallbacks[0]();
  expect(headerReads).not.toContain("authorization");
  expect(mocks.findApiKeyOwnerByHash).not.toHaveBeenCalled();
  expect(mocks.track).not.toHaveBeenCalled();
  expect(mocks.recordUsage).toHaveBeenCalledWith({
    event: "agent_use",
    userId: null,
    props: { door: "discovery", agent: "claude", who: "anonymous" },
  });
});
