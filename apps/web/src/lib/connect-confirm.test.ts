import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(async () => ({ id: "mailbox-1" })),
  sync: vi.fn(async () => undefined),
  hold: vi.fn(async () => "sealed"),
  owner: null as string | null,
  stateUses: 0,
}));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), connection: async () => undefined }));
vi.mock("./auth", () => ({ getAuth: () => ({ api: { getSession: async () => ({ user: { id: "u1" }, session: { id: "s1" } }) } }) }));
vi.mock("./oauth-state", () => ({ OAUTH_COOKIE: "state", oauthCookieOptions: { path: "/api/connect" }, verifyOAuthState: () => ({ verifier: "v", next: "/app/settings" }) }));
vi.mock("./env", () => ({ appUrl: () => "https://spookyparticles.com" }));
vi.mock("./connections", () => ({ saveConnection: mocks.save }));
vi.mock("@/db", () => ({ getDb: () => ({
  select: () => ({ from: () => ({ where: () => ({ limit: async () => mocks.owner ? [{ userId: mocks.owner }] : [] }) }) }),
  delete: () => ({ where: () => ({ returning: async () => mocks.stateUses++ === 0 ? [{ id: "state-1" }] : [] }) }),
}), schema: { account: { userId: "userId", providerId: "providerId", accountId: "accountId" }, verification: { id: "id", identifier: "identifier", value: "value" } } }));
vi.mock("./pending-login", () => ({ prepareGmailLogin: mocks.hold, PENDING_LOGIN_COOKIE: "sp_pending_login", pendingCookieOptions: { httpOnly: true, secure: true, sameSite: "lax", path: "/app/confirm-login", maxAge: 600 } }));
vi.mock("./sync", () => ({ startSync: mocks.sync }));
vi.mock("./analytics/server", () => ({ track: vi.fn(async () => undefined) }));

const { finishConnect } = await import("./connect");
const request = () => new Request("https://spookyparticles.com/api/connect/gmail/callback?code=c&state=s", { headers: { cookie: "state=sealed" } });
const exchange = async () => ({
  externalAccountId: "mail@example.com", display: "mail@example.com", scopes: ["gmail.readonly"],
  accessToken: "test-token", identity: { provider: "google" as const, accountId: "g2", email: "mail@example.com" },
});

it("a new Gmail mailbox and its Google login wait for confirmation", async () => {
  mocks.owner = null;
  mocks.stateUses = 0;
  mocks.save.mockClear(); mocks.sync.mockClear(); mocks.hold.mockClear();
  const response = await finishConnect(request(), "gmail", exchange);
  expect(response.headers.get("location")).toContain("/app/confirm-login");
  expect(mocks.hold).toHaveBeenCalledOnce();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(mocks.sync).not.toHaveBeenCalled();
});

it("an existing Google login on this account keeps the mailbox flow", async () => {
  mocks.owner = "u1";
  mocks.stateUses = 0;
  mocks.save.mockClear(); mocks.sync.mockClear(); mocks.hold.mockClear();
  await finishConnect(request(), "gmail", exchange);
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.sync).toHaveBeenCalledOnce();
  expect(mocks.hold).not.toHaveBeenCalled();
});

it("a Google login already assigned elsewhere still connects the mailbox with a note", async () => {
  mocks.owner = "u2";
  mocks.stateUses = 0;
  mocks.save.mockClear(); mocks.sync.mockClear(); mocks.hold.mockClear();
  const response = await finishConnect(request(), "gmail", exchange);
  expect(response.headers.get("location")).toContain("identity=other_account");
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.sync).toHaveBeenCalledOnce();
  expect(mocks.hold).not.toHaveBeenCalled();
});

it("no Google identity still connects the mailbox", async () => {
  mocks.owner = null;
  mocks.stateUses = 0;
  mocks.save.mockClear(); mocks.sync.mockClear(); mocks.hold.mockClear();
  const response = await finishConnect(request(), "gmail", async () => ({ ...await exchange(), identity: null }));
  expect(response.headers.get("location")).toContain("connected=gmail");
  expect(mocks.save).toHaveBeenCalledOnce();
  expect(mocks.hold).not.toHaveBeenCalled();
});

it("a second Gmail callback does not offer or save the login again", async () => {
  mocks.owner = null;
  mocks.stateUses = 0;
  mocks.save.mockClear(); mocks.sync.mockClear(); mocks.hold.mockClear();
  await finishConnect(request(), "gmail", exchange);
  const second = await finishConnect(request(), "gmail", exchange);
  expect(new URL(second.headers.get("location")!).searchParams.get("error")).toBe("state_mismatch");
  expect(mocks.hold).toHaveBeenCalledOnce();
  expect(mocks.save).not.toHaveBeenCalled();
});
