/** The fake Vercel API is read only with SPOOKY_E2E=1, and never in a production-like environment. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { e2eVercelApiOrigin } from "./auth-e2e";
import { buildVercelExchangeRequest } from "./providers/vercel-oauth";
import { vercelGet } from "./providers/vercel";

const FAKE = "http://127.0.0.1:4580";
const exchange = () => buildVercelExchangeRequest({ clientId: "c", clientSecret: "s", code: "x", redirectUri: "r" }).url;

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("fake Vercel API override", () => {
  it("is ignored without the flag, even with the fake's address set", () => {
    expect(e2eVercelApiOrigin({ SPOOKY_E2E_OAUTH_URL: FAKE })).toBeNull();
    vi.stubEnv("SPOOKY_E2E", "");
    vi.stubEnv("SPOOKY_E2E_OAUTH_URL", FAKE);
    expect(exchange()).toBe("https://api.vercel.com/v2/oauth/access_token");
  });

  it("the project reader goes to the real host without the flag", async () => {
    vi.stubEnv("SPOOKY_E2E", "");
    vi.stubEnv("SPOOKY_E2E_OAUTH_URL", FAKE);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await vercelGet("t", "/v10/projects", { limit: 1 });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://api.vercel.com/v10/projects?limit=1");
  });

  it("reads the fake only with the flag", async () => {
    vi.stubEnv("SPOOKY_E2E", "1");
    vi.stubEnv("SPOOKY_E2E_OAUTH_URL", FAKE);
    vi.stubEnv("NODE_ENV", "test");
    expect(exchange()).toBe(`${FAKE}/vercel-api/v2/oauth/access_token`);
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await vercelGet("t", "/v10/projects", { limit: 1 });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe(`${FAKE}/vercel-api/v10/projects?limit=1`);
  });

  it("is refused on Vercel and in production outside CI, flag or not", () => {
    expect(() => e2eVercelApiOrigin({ SPOOKY_E2E: "1", SPOOKY_E2E_OAUTH_URL: FAKE, VERCEL_ENV: "production" })).toThrow(/Refusing to start/);
    expect(() => e2eVercelApiOrigin({ SPOOKY_E2E: "1", SPOOKY_E2E_OAUTH_URL: FAKE, NODE_ENV: "production" })).toThrow(/outside CI/);
  });
});
