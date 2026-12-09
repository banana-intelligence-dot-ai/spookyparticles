/**
 * #90: GitHub, Google and Vercel can each create an account, a second provider on the same email never
 * joins the first account and gets one notice that never names how that account signs in, signed_up records the
 * real provider, and no account is ever made on an email the provider did not verify. Real Better Auth,
 * an in-memory store, and mocked provider endpoints.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { people, providerFetch, query, resetPeople, signInWith, type Provider } from "./test/auth-harness";
import { ACCOUNT_NOT_LINKED_NOTICE, VERCEL_UNVERIFIED_DETAIL, signInErrorDetail, signInErrorMessage } from "./sign-in-notice";

const mocks = vi.hoisted(() => ({
  store: {} as Record<string, unknown[]>,
  track: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(mocks.store as never) };
});
vi.mock("@/db", () => ({ getDb: () => ({}), schema: {} }));
vi.mock("./analytics/server", () => ({ track: mocks.track }));
vi.mock("./env", () => ({ appUrl: () => "https://spookyparticles.com", vercelSignInConfig: () => ({ clientId: "vercel-id", clientSecret: "vercel-secret" }) }));

const realFetch = globalThis.fetch;
const { getAuth } = await import("./auth");
const signUpWith = (provider: Provider) => signInWith(getAuth(), provider);
const notice = (location: string) => {
  const q = query(location);
  return signInErrorMessage(q.get("error"), q.get("provider"));
};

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
  mocks.track.mockClear();
  resetPeople();
});

describe("sign up with any of the three", () => {
  for (const provider of ["github", "google", "vercel"] as const) {
    it(`a new ${provider} sign-up creates an account and records ${provider}`, async () => {
      const to = await signUpWith(provider);
      expect(to).not.toContain("error=");
      expect(mocks.store.user).toHaveLength(1);
      expect(mocks.store.user).toMatchObject([{ emailVerified: true }]);
      expect(mocks.store.account).toMatchObject([{ providerId: provider }]);
      expect(mocks.track).toHaveBeenCalledWith(expect.any(String), "signed_up", { provider });
    });
  }
});

describe("an existing Vercel-only account", () => {
  it("signs in again with Vercel: no error, no second account, no second signed_up", async () => {
    await signUpWith("vercel");
    const to = await signUpWith("vercel");
    expect(to).not.toContain("error=");
    expect(mocks.store.user).toHaveLength(1);
    expect(mocks.store.account).toHaveLength(1);
    expect(mocks.track.mock.calls.filter((call) => call[1] === "signed_up")).toHaveLength(1);
  });
});

describe("no account on an unverified email", () => {
  it("refuses an unverified GitHub sign-up, makes no user, and says to verify with GitHub", async () => {
    people.github.verified = false;
    const to = await signUpWith("github");
    expect(query(to).get("error")).toBe("email_unverified");
    expect(mocks.store.user).toHaveLength(0);
    expect(mocks.store.account).toHaveLength(0);
    expect(mocks.store.session).toHaveLength(0);
    expect(mocks.track).not.toHaveBeenCalled();
    expect(notice(to)).toBe("Verify this email with GitHub first, then try again.");
  });

  it("refuses an unverified Google sign-up", async () => {
    people.google.verified = false;
    const to = await signUpWith("google");
    expect(query(to).get("error")).toBe("email_unverified");
    expect(mocks.store.user).toHaveLength(0);
  });

  it("refuses a Vercel sign-up whose email is not marked verified, missing claim included", async () => {
    people.vercel.verified = undefined;
    const to = await signUpWith("vercel");
    expect(query(to).get("error")).toBe("email_unverified");
    expect(mocks.store.user).toHaveLength(0);
    expect(notice(to)).toBe("Verify this email with Vercel first, then try again.");
  });

  it("a stranger with an unverified copy of an existing address does not get into that account", async () => {
    await signUpWith("google");
    people.github.verified = false;
    const to = await signUpWith("github");
    expect(to).toContain("error=");
    expect(mocks.store.user).toHaveLength(1);
    expect(mocks.store.account).toMatchObject([{ providerId: "google" }]);
    expect(mocks.store.session).toHaveLength(1);
  });
});

describe("a second provider on the same email never joins the first account", () => {
  const pairs: [Provider, Provider][] = [
    ["github", "google"], ["google", "github"],
    ["vercel", "github"], ["vercel", "google"],
    ["github", "vercel"], ["google", "vercel"],
  ];
  for (const [first, second] of pairs) {
    it(`${first} then ${second}: account_not_linked, and the notice does not name ${first}`, async () => {
      expect(await signUpWith(first)).not.toContain("error=");
      const to = await signUpWith(second);
      const q = query(to);
      expect(q.get("error")).toBe("account_not_linked");
      expect(q.get("provider")).toBe(second);
      expect(q.has("ways")).toBe(false);
      expect(mocks.store.user).toHaveLength(1);
      expect(mocks.store.account).toHaveLength(1);
      expect(mocks.store.account).toMatchObject([{ providerId: first }]);
      expect(mocks.store.session).toHaveLength(1);
      expect(notice(to)).toBe(ACCOUNT_NOT_LINKED_NOTICE);
    });
  }
});

describe("a failed sign-in never reveals how an email already signs in", () => {
  for (const existing of ["github", "google", "vercel"] as const) {
    it(`an account made with ${existing}: verified and unverified tries with the other two get one notice, with no way named`, async () => {
      expect(await signUpWith(existing)).not.toContain("error=");
      const notices = new Set<string | null>();
      for (const other of (["github", "google", "vercel"] as const).filter((p) => p !== existing)) {
        for (const verified of [true, false]) {
          resetPeople();
          people[other].verified = verified;
          const to = await signUpWith(other);
          const q = query(to);
          expect(q.get("error")).toBe("account_not_linked");
          expect(q.has("ways")).toBe(false);
          notices.add(notice(to));
        }
      }
      expect([...notices]).toEqual([ACCOUNT_NOT_LINKED_NOTICE]);
      expect(mocks.store.user).toHaveLength(1);
      expect(mocks.store.account).toMatchObject([{ providerId: existing }]);
    });
  }
});

describe("#90 r4: a Vercel sign-up with no email_verified claim is refused, with a clear second line", () => {
  it("makes no user and tells them to verify in Vercel, or use GitHub or Google", async () => {
    people.vercel.verified = undefined;
    const to = await signUpWith("vercel");
    const q = query(to);
    expect(q.get("error")).toBe("email_unverified");
    expect(mocks.store.user).toHaveLength(0);
    expect(mocks.store.account).toHaveLength(0);
    expect(mocks.store.session).toHaveLength(0);
    expect(signInErrorDetail(q.get("error"), q.get("provider"))).toBe(VERCEL_UNVERIFIED_DETAIL);
  });
});
