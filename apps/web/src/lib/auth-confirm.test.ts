import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ORIGIN, people, providerFetch, resetPeople } from "./test/auth-harness";

const mocks = vi.hoisted(() => ({ store: {} as Record<string, unknown[]>, pending: [] as unknown[] }));
vi.mock("better-auth/adapters/drizzle", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { drizzleAdapter: () => memoryAdapter(mocks.store as never) };
});
vi.mock("@/db", async (original) => ({
  ...await original<typeof import("@/db")>(),
  getDb: () => ({ delete: () => ({ where: async () => undefined }), insert: () => ({ values: async (value: unknown) => { mocks.pending.push(value); } }) }),
}));
vi.mock("./analytics/server", () => ({ track: vi.fn(async () => undefined) }));
vi.mock("./env", () => ({ appUrl: () => ORIGIN, vercelSignInConfig: () => ({ clientId: "vercel-id", clientSecret: "vercel-secret" }) }));

const realFetch = globalThis.fetch;
const { getAuth } = await import("./auth");
const cookie = (res: Response) => res.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ");

beforeAll(() => {
  process.env.BETTER_AUTH_SECRET = "test-secret-test-secret-test-secret-1234";
  process.env.SP_MASTER_KEY = Buffer.alloc(32, 3).toString("base64");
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
  mocks.pending.length = 0;
  resetPeople();
});

for (const provider of ["github", "google", "vercel"] as const) {
it(`sign-out cancels a ${provider} login that is being added`, async () => {
  const auth = getAuth();
  const start = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/social`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "/app" }),
  }));
  const state = new URL((await start.json() as { url: string }).url).searchParams.get("state");
  const signedIn = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/google?code=one&state=${state}`, { headers: { cookie: cookie(start) } }));
  expect(signedIn.headers.get("location")).toContain("/app");
  expect(mocks.store.account).toHaveLength(1);
  const sessionCookie = cookie(signedIn);
  const link = await auth.handler(new Request(`${ORIGIN}/api/auth/link-social`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: sessionCookie },
    body: JSON.stringify({ provider, callbackURL: "/app/settings", errorCallbackURL: "/login-message" }),
  }));
  const linkState = new URL((await link.json() as { url: string }).url).searchParams.get("state");
  expect(linkState).toBeTruthy();
  await auth.handler(new Request(`${ORIGIN}/api/auth/sign-out`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: sessionCookie }, body: "{}",
  }));
  if (provider === "github") { people.github.id = 2; people.github.email = "second@example.com"; }
  if (provider === "google") { people.google.sub = "g-2"; people.google.email = "second@example.com"; }
  if (provider === "vercel") { people.vercel.sub = "v-2"; people.vercel.email = "second@example.com"; }
  const linkCookies = Object.fromEntries(`${sessionCookie}; ${cookie(link)}`.split("; ").map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));
  const back = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/${provider}?code=two&state=${linkState}`, { headers: { cookie: Object.entries(linkCookies).map(([k, v]) => `${k}=${v}`).join("; ") } }));
  expect(back.headers.get("location")).toContain("/login-message");
  expect(mocks.store.account).toHaveLength(1);
  expect(mocks.store.session).toHaveLength(0);
  expect(mocks.pending).toHaveLength(0);
});
}

for (const provider of ["github", "google", "vercel"] as const) {
it(`a signed-in ${provider} callback shows confirmation with a sealed cookie and no account row`, async () => {
  const auth = getAuth();
  const start = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/social`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "/app" }),
  }));
  const state = new URL((await start.json() as { url: string }).url).searchParams.get("state");
  const signedIn = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/google?code=one&state=${state}`, { headers: { cookie: cookie(start) } }));
  const sessionCookie = cookie(signedIn);
  const link = await auth.handler(new Request(`${ORIGIN}/api/auth/link-social`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie: sessionCookie },
    body: JSON.stringify({ provider, callbackURL: "/app/settings", errorCallbackURL: "/login-message" }),
  }));
  const linkState = new URL((await link.json() as { url: string }).url).searchParams.get("state");
  const linkCookies = Object.fromEntries(`${sessionCookie}; ${cookie(link)}`.split("; ").map((x) => [x.slice(0, x.indexOf("=")), x.slice(x.indexOf("=") + 1)]));
  if (provider === "github") { people.github.id = 2; people.github.email = "second@example.com"; }
  if (provider === "google") { people.google.sub = "g-2"; people.google.email = "second@example.com"; }
  if (provider === "vercel") { people.vercel.sub = "v-2"; people.vercel.email = "second@example.com"; }
  const back = await auth.handler(new Request(`${ORIGIN}/api/auth/callback/${provider}?code=two&state=${linkState}`, { headers: { cookie: Object.entries(linkCookies).map(([k, v]) => `${k}=${v}`).join("; ") } }));
  expect(back.headers.get("location")).toContain("/app/confirm-login");
  expect(mocks.store.account).toHaveLength(1);
  expect(mocks.store.session).toHaveLength(1);
  expect(mocks.pending).toHaveLength(1);
  const heldCookie = back.headers.getSetCookie().find((line) => line.startsWith("sp_pending_login="));
  expect(heldCookie).toContain("HttpOnly");
  expect(heldCookie).toContain("Secure");
  expect(heldCookie).toContain("SameSite=Lax");
});
}

it("link-social id tokens cannot add a login directly", async () => {
  const response = await getAuth().handler(new Request(`${ORIGIN}/api/auth/link-social`, {
    method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", idToken: { token: "test-token" } }),
  }));
  expect(response.status).toBe(403);
  expect(mocks.store.account).toHaveLength(0);
});
