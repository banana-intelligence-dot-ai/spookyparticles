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

it("api-loop-closed: loop=closed passes the filter and limit through, any other loop is a 400, no loop is as before", async () => {
  const ok = await GET(new Request("https://example.com/api/v1/public/fixes?loop=closed&limit=5"), undefined);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toContain("s-maxage=60");
  expect(mocks.publicFeed).toHaveBeenLastCalledWith({ before: undefined, beforeId: undefined, limit: 5, loop: "closed" });
  for (const bad of ["open", "", "Closed", "all"]) {
    const res = await GET(new Request(`https://example.com/api/v1/public/fixes?loop=${bad}`), undefined);
    expect(res.status).toBe(400);
  }
  mocks.publicFeed.mockClear();
  await GET(new Request("https://example.com/api/v1/public/fixes?limit=50"), undefined);
  expect(mocks.publicFeed).toHaveBeenLastCalledWith({ before: undefined, beforeId: undefined, limit: 50 });
});

it("keeps the homepage list's params and redirects any other query string with a 308", async () => {
  const ok = await GET(new Request("https://spookyparticles.com/api/v1/public/fixes?limit=50&before=2026-12-09T10%3A00%3A00.000Z&beforeId=abc"), undefined);
  expect(ok.status).toBe(200);
  const res = await GET(new Request("https://spookyparticles.com/api/v1/public/fixes?x=1&limit=5"), undefined);
  expect(res.status).toBe(308);
  expect(res.headers.get("location")).toBe("https://spookyparticles.com/api/v1/public/fixes?limit=5");
  const bare = await GET(new Request("https://spookyparticles.com/api/v1/public/fixes?utm=1"), undefined);
  expect(bare.headers.get("location")).toBe("https://spookyparticles.com/api/v1/public/fixes");
});
