/** #89 Part 3: the dashboard's own fetches from a signed-in browser are not agent use. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { shouldCountAgentUse } from "./agent-use-policy";

const original = process.env.VERCEL_ENV;
beforeEach(() => {
  process.env.VERCEL_ENV = "production";
});
afterAll(() => {
  if (original === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = original;
});

const browserUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const req = (url: string, headers: Record<string, string>, method = "GET") => new Request(url, { method, headers });

describe("shouldCountAgentUse, signed-in browser", () => {
  it("does not count a same-origin dashboard fetch with no Authorization header", () => {
    expect(shouldCountAgentUse(req("https://spookyparticles.com/api/v1/agents", { "user-agent": browserUa, "sec-fetch-site": "same-origin", cookie: "session=x" }))).toBe(false);
  });
  it("regression guard: still counts an API-key request, even marked same-origin", () => {
    expect(shouldCountAgentUse(req("https://spookyparticles.com/api/v1/open", { "user-agent": "claude-code/2.0", authorization: "Bearer sp_test_not_a_key", "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(shouldCountAgentUse(req("https://spookyparticles.com/api/v1/open", { "user-agent": "curl/8.0", authorization: "Bearer sp_test_not_a_key" }))).toBe(true);
  });
  it("regression guard: still counts an MCP request", () => {
    expect(shouldCountAgentUse(req("https://spookyparticles.com/api/mcp", { "user-agent": "claude-code/2.0", authorization: "Bearer sp_test_not_a_key", "content-type": "application/json" }, "POST"))).toBe(true);
  });
  it("regression guard: still counts a setup.md read", () => {
    expect(shouldCountAgentUse(req("https://spookyparticles.com/setup.md", { "user-agent": "Claude-User/1.0" }))).toBe(true);
  });
});
