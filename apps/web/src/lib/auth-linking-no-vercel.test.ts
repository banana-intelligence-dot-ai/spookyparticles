/**
 * #90 r2 security: implicit account linking is off in every environment. With no Vercel sign-in config
 * (preview, local), a second provider on the same verified email still never joins the first account.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { providerFetch, query, resetPeople, signInWith } from "./test/auth-harness";

const mocks = vi.hoisted(() => ({ store: {} as Record<string, unknown[]> }));

vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(mocks.store as never) };
});
vi.mock("@/db", () => ({ getDb: () => ({}), schema: {} }));
vi.mock("./analytics/server", () => ({ track: vi.fn(async () => undefined) }));
vi.mock("./env", () => ({ appUrl: () => "https://preview.spookyparticles.com", vercelSignInConfig: () => null }));

const realFetch = globalThis.fetch;
const { getAuth } = await import("./auth");

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-1234";
  process.env.GITHUB_CLIENT_ID = "github-id";
  process.env.GITHUB_CLIENT_SECRET = "github-secret";
  process.env.GOOGLE_CLIENT_ID = "google-id";
  process.env.GOOGLE_CLIENT_SECRET = "google-secret";
  vi.stubGlobal("fetch", vi.fn(providerFetch(realFetch)));
});
afterAll(() => vi.unstubAllGlobals());

beforeEach(() => {
  for (const key of Object.keys(mocks.store)) delete mocks.store[key];
  Object.assign(mocks.store, { user: [], session: [], account: [], verification: [] });
  resetPeople();
});

describe("linking stays off with no Vercel config", () => {
  it("the config itself turns implicit linking off", () => {
    expect(getAuth().options.account?.accountLinking?.disableImplicitLinking).toBe(true);
  });

  it("GitHub then Google on the same verified email: two sign-ins, one account, one login method", async () => {
    expect(await signInWith(getAuth(), "github")).not.toContain("error=");
    const to = await signInWith(getAuth(), "google");
    expect(query(to).get("error")).toBe("account_not_linked");
    expect(mocks.store.user).toHaveLength(1);
    expect(mocks.store.account).toMatchObject([{ providerId: "github" }]);
  });

  it("Google then GitHub, the same", async () => {
    expect(await signInWith(getAuth(), "google")).not.toContain("error=");
    const to = await signInWith(getAuth(), "github");
    expect(query(to).get("error")).toBe("account_not_linked");
    expect(mocks.store.account).toMatchObject([{ providerId: "google" }]);
  });
});
