import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: () => ({
  select: () => ({ from: () => ({ where: () => Object.assign(Promise.resolve([]), { limit: async () => [m.user] }) }) }),
}) }));

const m = vi.hoisted(() => ({
  arrivals: new Map<string, { ref: string | null; utmSource: string | null; utmCampaign: string | null; path: string | null }>(),
  recordUsage: vi.fn(),
  created: new Set<string>(),
  listProjects: vi.fn(),
  oauthRef: undefined as string | undefined,
  user: { email: "maker@example.com", emailVerified: true },
  options: [] as Record<string, unknown>[],
  record: vi.fn(async () => true),
  alert: vi.fn(async () => "sent"),
}));
vi.mock("@/lib/first-run-autowatch", () => ({ recordFirstRunAutowatch: m.record }));
vi.mock("@/lib/first-install-alert", () => ({ alertFirstOutsideInstall: m.alert }));
vi.mock("@/lib/env", () => ({ appUrl: () => "https://spooky.example", vercelIntegrationConfig: () => ({ slug: "spooky", clientId: "id", clientSecret: "s" }) }));
vi.mock("@/lib/connect", () => ({
  sessionUserId: async () => "u1",
  signInRedirect: () => new Response(null, { status: 302 }),
  readStateCookie: () => "cookie",
  appRedirect: (path: string) => Response.redirect(`https://spooky.example${path}`),
}));
vi.mock("@/lib/oauth-state", () => ({
  OAUTH_COOKIE: "oauth", oauthCookieOptions: { path: "/" },
  createOAuthState: (_user: string, _provider: string, ref?: string) => { m.oauthRef = ref; return { state: "st", cookieValue: "cv" }; },
  verifyOAuthState: () => ({ next: m.oauthRef }),
}));
vi.mock("@/lib/analytics/usage", async (original) => ({
  ...await original(),
  recordUsage: m.recordUsage,
  rememberArrival: async (userId: string, a: never) => { if (!m.arrivals.has(userId)) m.arrivals.set(userId, a); },
}));
vi.mock("@/lib/providers/vercel-oauth", () => ({ exchangeVercelCode: async () => ({ access_token: "opaque", team_id: "team_1", user_id: "v1", installation_id: "inst" }) }));
vi.mock("@/lib/providers/vercel", () => ({ vercelGet: async () => ({ projects: [{ id: "prj_1" }] }), listProjects: m.listProjects }));
vi.mock("@/lib/vercel-integration", async (original) => ({
  ...await original(),
  installDisplayName: async () => "Team",
  retireCoveredTokens: async () => 0,
  saveVercelIntegration: async () => ({ id: "11111111-1111-1111-1111-111111111111" }),
}));
vi.mock("@/lib/sync", () => ({ startSync: vi.fn() }));
vi.mock("@/lib/checkin-create", () => ({
  createJobFromBody: async (_actor: unknown, body: { name: string }, options: { externalRef: string; vercelConnectionId: string }) => { m.created.add(options.externalRef); m.options.push(options); return { name: body.name }; },
}));

import { GET as start } from "./start/route";
import { GET as callback } from "./callback/route";

const TWO_CRONS = { projects: [{ id: "prj_1", name: "site", schedules: [
  { path: "/api/one", schedule: "0 1 * * *", timeZone: null },
  { path: "/api/two", schedule: "0 2 * * *", timeZone: null },
], schedulesKnown: true }], truncated: false, schedulesRefused: false, schedulesRead: true };
const back = () => callback(new Request("https://spooky.example/api/connect/vercel/callback?code=c&state=st&configurationId=icfg_1"));

describe("Install on Vercel with ref=h7", () => {
  beforeEach(() => {
    m.arrivals.clear();
    m.created.clear();
    m.options = [];
    m.user = { email: "maker@example.com", emailVerified: true };
    m.oauthRef = undefined;
    vi.clearAllMocks();
    m.listProjects.mockResolvedValue(TWO_CRONS);
  });

  it("credits h7 and logs vercel_install with crons: 2, counts only", async () => {
    const res = await start(new Request("https://spooky.example/api/connect/vercel/start?ref=h7"));
    expect(res.headers.get("location")).toMatch(/^https:\/\/vercel\.com\/integrations\/spooky\/new\?state=st$/);
    const done = await back();
    expect(done.headers.get("location")).toBe("https://spooky.example/app/settings/vercel-installed?connection=11111111-1111-1111-1111-111111111111");
    expect(m.created.size).toBe(2);
    const installs = m.recordUsage.mock.calls.map(([e]) => e).filter((e) => e.event === "vercel_install");
    expect(installs).toEqual([expect.objectContaining({ userId: "u1", props: { crons: 2 }, arrival: expect.objectContaining({ ref: "h7" }) })]);
    expect(JSON.stringify(installs)).not.toMatch(/site|api\/one|opaque/);
  });

  it("a second install adds no new check-ins", async () => {
    await start(new Request("https://spooky.example/api/connect/vercel/start?ref=h7"));
    await back();
    await back();
    expect(m.created.size).toBe(2);
  });

  it("credits the validated install ref while keeping an older first-touch ref", async () => {
    m.arrivals.set("u1", { ref: "old-campaign", utmSource: null, utmCampaign: null, path: "/" });
    await start(new Request("https://spooky.example/api/connect/vercel/start?ref=h7"));
    await back();
    expect(m.arrivals.get("u1")?.ref).toBe("old-campaign");
    expect(m.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ event: "vercel_install", arrival: { ref: "h7" } }));
  });

  it("a failed cron read still finishes the install and logs crons: 0", async () => {
    m.listProjects.mockRejectedValue(new Error("Vercel 500"));
    const done = await back();
    expect(done.headers.get("location")).toContain("incomplete=1");
    expect(m.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ event: "vercel_install", props: { crons: 0 } }));
  });

  it("carries incomplete and capped read states to the result", async () => {
    m.listProjects.mockResolvedValue({ ...TWO_CRONS, truncated: true, projects: [{ id: "prj_1", name: "site", schedulesKnown: true, schedules: Array.from({ length: 501 }, (_, n) => ({ path: `/api/${n}`, schedule: "0 1 * * *", timeZone: null })) }] });
    const done = await back();
    expect(m.created.size).toBe(500);
    expect(done.headers.get("location")).toContain("incomplete=1&capped=1");
  });

  it("logs a fixed code and row id for check-in creation errors", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const create = await import("@/lib/checkin-create");
    vi.spyOn(create, "createJobFromBody").mockRejectedValueOnce(new Error("private provider detail"));
    await back();
    expect(error).toHaveBeenCalledWith("[vercel install] cron_watch_failed", "11111111-1111-1111-1111-111111111111");
    expect(JSON.stringify(error.mock.calls)).not.toContain("private provider detail");
    error.mockRestore();
  });

  it("a signed-out visitor keeps ref=h7 through sign-in", async () => {
    const connect = await import("@/lib/connect");
    vi.spyOn(connect, "sessionUserId").mockResolvedValueOnce(null);
    const res = await start(new Request("https://spooky.example/api/connect/vercel/start?ref=h7"));
    const to = new URL(res.headers.get("location")!);
    expect(to.searchParams.get("ref")).toBe("h7");
    expect(to.searchParams.get("returnTo")).toBe("/api/connect/vercel/start?ref=h7");
  });

  describe("the dark-launch gate is decided on the server, from the verified address in our database", () => {
    const callbackWith = (extra: string, headers: Record<string, string> = {}) => callback(new Request(`https://spooky.example/api/connect/vercel/callback?code=c&state=st&configurationId=icfg_1${extra}`, { headers }));

    it("a client-supplied +spookytest value (query, header or cookie) enables nothing for an ordinary account", async () => {
      await callbackWith("&email=me%2Bspookytest%40x.com&spookytest=1&rollout=all&identity=1", { "x-spookytest": "1", "x-user-email": "me+spookytest@x.com", cookie: "spookytest=1; email=me%2Bspookytest%40x.com" });
      expect(m.created.size).toBe(2);
      expect(m.options.every((o) => o.vercelProjectId === undefined && o.path === undefined)).toBe(true);
      expect(m.record).not.toHaveBeenCalled();
      expect(m.alert).not.toHaveBeenCalled();
    });

    it("an unverified +spookytest address in our database enables nothing", async () => {
      m.user = { email: "me+spookytest@x.com", emailVerified: false };
      await back();
      expect(m.options.every((o) => o.vercelProjectId === undefined)).toBe(true);
      expect(m.record).not.toHaveBeenCalled();
    });

    it("a verified +spookytest address in our database gets the identity, the event and the alert call", async () => {
      m.user = { email: "Me+SpookyTest@x.com", emailVerified: true };
      await back();
      expect(m.options.map((o) => [o.vercelProjectId, o.path])).toEqual([["prj_1", "/api/one"], ["prj_1", "/api/two"]]);
      expect(m.record).toHaveBeenCalledTimes(1);
      expect(m.alert).toHaveBeenCalledTimes(1);
    });
  });
});
