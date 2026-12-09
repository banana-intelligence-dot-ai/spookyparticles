/** #89 Part 2: signed_up records the real provider, never the route template's ":id". */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: null as null | { databaseHooks: { user: { create: { after: (user: { id: string }, context: unknown) => Promise<void> } } } },
  track: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("better-auth", () => ({ betterAuth: (config: typeof mocks.config) => { mocks.config = config; return {}; } }));
vi.mock("better-auth/adapters/drizzle", () => ({ drizzleAdapter: () => ({}) }));
vi.mock("better-auth/next-js", () => ({ nextCookies: () => ({}) }));
vi.mock("@/db", () => ({ getDb: () => ({}), schema: {} }));
vi.mock("./analytics/server", () => ({ track: mocks.track }));
vi.mock("./env", () => ({ appUrl: () => "https://spookyparticles.com", vercelSignInConfig: () => ({ clientId: "id", clientSecret: "secret" }) }));

const { getAuth } = await import("./auth");

const signUp = async (context: unknown) => {
  getAuth();
  await mocks.config!.databaseHooks.user.create.after({ id: "u-test" }, context);
  return (mocks.track.mock.calls.at(-1)?.[2] as { provider: unknown }).provider;
};

beforeEach(() => mocks.track.mockClear());

describe("signed_up provider", () => {
  it("records vercel for a sign-up through /callback/vercel", async () => {
    expect(await signUp({ path: "/callback/:id", params: { id: "vercel" }, request: new Request("https://spookyparticles.com/api/auth/callback/vercel?code=c&state=s") })).toBe("vercel");
  });
  it("records null, never \":id\", for a hook context without params", async () => {
    expect(await signUp({ path: "/callback/:id" })).toBeNull();
    expect(await signUp({ path: "/callback/:id", params: {} })).toBeNull();
  });
  it("falls back to the real request path when params are missing", async () => {
    expect(await signUp({ path: "/callback/:id", request: new Request("https://spookyparticles.com/api/auth/callback/github?code=c") })).toBe("github");
  });
});
