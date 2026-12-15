/** #109: the fake OAuth wiring exists only in CI and test builds. Production-like environments refuse it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertE2EAllowed, e2eDbProxy, e2eOAuthOrigin, e2eRefusal, installE2EFetchRewrite } from "./auth-e2e";

const ON = { SPOOKY_E2E: "1", SPOOKY_E2E_OAUTH_URL: "http://127.0.0.1:4580", SPOOKY_E2E_DB_PROXY: "http://127.0.0.1:5480" };

describe("SPOOKY_E2E refusal", () => {
  it("refuses on Vercel production, preview and development", () => {
    for (const VERCEL_ENV of ["production", "preview", "development"]) {
      const env = { ...ON, VERCEL_ENV, NODE_ENV: "production", CI: "true" };
      expect(e2eRefusal(env)).toMatch(/Vercel/);
      expect(() => assertE2EAllowed(env)).toThrow(/Refusing to start/);
      expect(() => e2eOAuthOrigin(env)).toThrow(/Refusing to start/);
      expect(() => e2eDbProxy(env)).toThrow(/Refusing to start/);
    }
  });

  it("refuses with VERCEL=1 alone (Vercel builds)", () => {
    expect(() => assertE2EAllowed({ ...ON, VERCEL: "1" })).toThrow(/Refusing to start/);
  });

  it("refuses NODE_ENV=production without CI=true", () => {
    for (const CI of [undefined, "", "false", "1"]) {
      expect(() => assertE2EAllowed({ ...ON, NODE_ENV: "production", CI })).toThrow(/outside CI/);
    }
  });

  it("allows next start in CI and the test runner", () => {
    expect(e2eRefusal({ ...ON, NODE_ENV: "production", CI: "true" })).toBeNull();
    expect(e2eRefusal({ ...ON, NODE_ENV: "test" })).toBeNull();
    expect(e2eOAuthOrigin({ ...ON, NODE_ENV: "production", CI: "true" })).toBe("http://127.0.0.1:4580");
    expect(e2eDbProxy({ ...ON, NODE_ENV: "production", CI: "true" })).toBe("127.0.0.1:5480");
  });

  it("is off, and never reads the fake URLs, unless SPOOKY_E2E is exactly 1", () => {
    for (const SPOOKY_E2E of [undefined, "", "0", "true", "yes", "on"]) {
      const env = { ...ON, SPOOKY_E2E, NODE_ENV: "production", VERCEL_ENV: "production" };
      expect(e2eRefusal(env)).toBeNull();
      expect(e2eOAuthOrigin(env)).toBeNull();
      expect(e2eDbProxy(env)).toBeNull();
    }
  });

  it("only points at this machine", () => {
    for (const url of ["https://127.0.0.1:4580", "http://evil.example", "http://10.0.0.5:4580", "http://127.0.0.1.evil.example"]) {
      expect(() => e2eOAuthOrigin({ ...ON, SPOOKY_E2E_OAUTH_URL: url })).toThrow(/127.0.0.1 or localhost/);
      expect(() => e2eDbProxy({ ...ON, SPOOKY_E2E_DB_PROXY: url })).toThrow(/127.0.0.1 or localhost/);
    }
    expect(() => e2eOAuthOrigin({ SPOOKY_E2E: "1" })).toThrow(/needs SPOOKY_E2E_OAUTH_URL/);
  });
});

describe("server start", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("instrumentation register() throws with SPOOKY_E2E=1 on Vercel", async () => {
    vi.stubEnv("SPOOKY_E2E", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    const { register } = await import("../instrumentation");
    expect(() => register()).toThrow(/Refusing to start/);
  });

  it("instrumentation register() is quiet without SPOOKY_E2E", async () => {
    vi.stubEnv("SPOOKY_E2E", "");
    vi.stubEnv("VERCEL_ENV", "production");
    const { register } = await import("../instrumentation");
    expect(() => register()).not.toThrow();
  });
});

describe("fetch rewrite", () => {
  const real = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = real;
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("spooky.e2e.fetch")];
  });

  it("leaves fetch untouched in production even with the fake URL set", () => {
    installE2EFetchRewrite({ ...ON, SPOOKY_E2E: undefined, NODE_ENV: "production", VERCEL_ENV: "production" });
    expect(globalThis.fetch).toBe(real);
    expect(() => installE2EFetchRewrite({ ...ON, NODE_ENV: "production", VERCEL_ENV: "production" })).toThrow(/Refusing to start/);
    expect(globalThis.fetch).toBe(real);
  });

  it("rewrites only the exact provider URLs", async () => {
    const seen: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seen.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      return new Response("{}");
    }) as typeof fetch;
    installE2EFetchRewrite({ ...ON, NODE_ENV: "test" });
    await fetch("https://github.com/login/oauth/access_token", { method: "POST" });
    await fetch("https://api.github.com/user");
    await fetch("https://api.github.com/user/emails");
    await fetch("https://oauth2.googleapis.com/token", { method: "POST" });
    await fetch("https://api.vercel.com/login/oauth/token", { method: "POST" });
    await fetch("https://api.vercel.com/login/oauth/userinfo");
    await fetch("https://api.github.com/user/installations");
    await fetch("https://api.vercel.com/v2/user");
    expect(seen).toEqual([
      "http://127.0.0.1:4580/github/token",
      "http://127.0.0.1:4580/github/user",
      "http://127.0.0.1:4580/github/user/emails",
      "http://127.0.0.1:4580/google/token",
      "http://127.0.0.1:4580/vercel/token",
      "http://127.0.0.1:4580/vercel/userinfo",
      "https://api.github.com/user/installations",
      "https://api.vercel.com/v2/user",
    ]);
  });
});
