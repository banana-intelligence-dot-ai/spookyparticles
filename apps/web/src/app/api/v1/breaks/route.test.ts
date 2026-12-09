import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  keyScopes: ["read"] as ("read" | "write")[],
  reportBreak: vi.fn(),
  listBreaks: vi.fn(),
}));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", async () => {
  const { createRequireActor } = await import("@/lib/actor");
  return {
    requireActor: createRequireActor({
      getSessionUserId: async () => null,
      findApiKeyByHash: async () => ({ id: "key-1", userId: "owner-1", scopes: mocks.keyScopes, revokedAt: null, expiresAt: null }),
      touchApiKey: async () => {},
    }),
  };
});
vi.mock("@/lib/breaks", () => ({ reportBreak: mocks.reportBreak, listBreaks: mocks.listBreaks }));

import { GET, POST } from "./route";

const req = (method: string, url = "https://spooky.example/api/v1/breaks", body?: unknown) =>
  new Request(url, { method, headers: { authorization: "Bearer sp_test_key", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => { vi.clearAllMocks(); mocks.keyScopes = ["read"]; });

it("a read key calling POST /api/v1/breaks gets 403 and nothing is reported", async () => {
  const res = await POST(req("POST", undefined, { what: "Broke", howToSee: "Look", noticedBy: "user" }), undefined);
  expect(res.status).toBe(403);
  expect(mocks.reportBreak).not.toHaveBeenCalled();
});

it("a write key POST reports the break through the shared core", async () => {
  mocks.keyScopes = ["read", "write"];
  mocks.reportBreak.mockResolvedValue({ break: { id: "b1" }, check: null, proof: null });
  const res = await POST(req("POST", undefined, { what: "Broke", howToSee: "Look", noticedBy: "user" }), undefined);
  expect(res.status).toBe(201);
  expect(mocks.reportBreak).toHaveBeenCalledWith(expect.objectContaining({ userId: "owner-1" }), { what: "Broke", howToSee: "Look", noticedBy: "user" });
});

it("a read key GET passes since and returns the score", async () => {
  mocks.listBreaks.mockResolvedValue({ breaks: [], score: { since: "2026-11-01T00:00:00.000Z", total: 0, spookyFirst: 0, share: null } });
  const res = await GET(req("GET", "https://spooky.example/api/v1/breaks?since=2026-11-01T00:00:00Z"), undefined);
  expect(res.status).toBe(200);
  expect(mocks.listBreaks).toHaveBeenCalledWith("owner-1", "2026-11-01T00:00:00Z");
  expect((await res.json()).score.share).toBeNull();
});
