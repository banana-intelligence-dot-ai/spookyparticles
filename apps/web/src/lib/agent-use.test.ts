import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  scheduled: [] as Array<() => unknown>,
  after: vi.fn((callback: () => unknown) => {
    mocks.scheduled.push(callback);
  }),
  findApiKeyOwnerByHash: vi.fn(async (_hash: string) => null as { userId: string } | null),
  recordUsage: vi.fn(async (..._args: unknown[]) => undefined),
  track: vi.fn(async (..._args: unknown[]) => undefined),
}));

vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@vercel/analytics/server", () => ({ track: mocks.track }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: mocks.recordUsage }));
vi.mock("@/lib/api-keys", () => ({ findApiKeyOwnerByHash: mocks.findApiKeyOwnerByHash }));

import { agentClient, recordAgentUse } from "./agent-use";

const originalVercelEnv = process.env.VERCEL_ENV;
const originalOurUserIds = process.env.SPOOKY_OUR_USER_IDS;
const originalDevUserIds = process.env.SPOOKY_DEV_USER_IDS;
const request = (userAgent: string, init?: RequestInit, url = "https://spookyparticles.com/llms.txt") =>
  new Request(url, { ...init, headers: { "user-agent": userAgent, ...init?.headers } });
const runScheduled = async () => {
  await Promise.all(mocks.scheduled.splice(0).map((callback) => callback()));
};

beforeEach(() => {
  process.env.VERCEL_ENV = "production";
  process.env.SPOOKY_OUR_USER_IDS = "our-user";
  process.env.SPOOKY_DEV_USER_IDS = "dev-user";
  vi.clearAllMocks();
  mocks.scheduled.length = 0;
  mocks.findApiKeyOwnerByHash.mockResolvedValue(null);
  mocks.track.mockResolvedValue(undefined);
  mocks.recordUsage.mockResolvedValue(undefined);
});

afterAll(() => {
  if (originalVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = originalVercelEnv;
  if (originalOurUserIds === undefined) delete process.env.SPOOKY_OUR_USER_IDS;
  else process.env.SPOOKY_OUR_USER_IDS = originalOurUserIds;
  if (originalDevUserIds === undefined) delete process.env.SPOOKY_DEV_USER_IDS;
  else process.env.SPOOKY_DEV_USER_IDS = originalDevUserIds;
});

describe("agentClient", () => {
  it.each([
    ["ClaudeBot/1.0", "claude"],
    ["Anthropic-AI", "claude"],
    ["OpenAI-Operator", "chatgpt"],
    ["ChatGPT-User", "chatgpt"],
    ["Gemini-Deep-Research", "gemini"],
    ["Google-Extended", "gemini"],
    ["Cursor/1.0", "cursor"],
    ["Grok/3", "grok"],
    ["xAI-Agent", "grok"],
    ["PerplexityBot", "perplexity"],
    ["Googlebot/2.1 Gemini", "other"],
    ["Mozilla/5.0", "other"],
  ])("maps %s to %s", (userAgent, expected) => {
    expect(agentClient(userAgent)).toBe(expected);
  });
});

describe("recordAgentUse", () => {
  it("adds only tool and optional action to existing agent_use props for eligible core and alias calls, once each, including validation failures", async () => {
    mocks.findApiKeyOwnerByHash.mockResolvedValue({ userId: "our-user" });
    const before = mocks.recordUsage.mock.calls.length;

    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_core" } }), "mcp", { tool: "projects", action: "status" });
    await runScheduled();
    expect(mocks.recordUsage.mock.calls.length).toBe(before + 1);
    const coreRecord = mocks.recordUsage.mock.calls[before]?.[0] as { props: Record<string, unknown> };
    expect(coreRecord).toEqual({
      event: "agent_use",
      userId: null,
      props: { door: "mcp", agent: "claude", who: "ours", tool: "projects", action: "status" },
    });
    expect(Object.keys(coreRecord.props).sort()).toEqual(["action", "agent", "door", "tool", "who"]);

    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_alias" } }), "mcp", { tool: "project_status" });
    await runScheduled();
    expect(mocks.recordUsage.mock.calls.length).toBe(before + 2);
    const aliasRecord = mocks.recordUsage.mock.calls[before + 1]?.[0] as { props: Record<string, unknown> };
    expect(aliasRecord).toEqual({
      event: "agent_use",
      userId: null,
      props: { door: "mcp", agent: "claude", who: "ours", tool: "project_status" },
    });
    expect(Object.keys(aliasRecord.props).sort()).toEqual(["agent", "door", "tool", "who"]);
  });

  it("shouldCountAgentUse exclusions record no MCP agent_use event; keyless calls never carry tool or action props", () => {
    const excluded = [
      request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_x", "x-spooky-monitor": "1" } }, "https://spookyparticles.com/api/mcp"),
      request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_x" } }, "https://spookyparticles.com/api/mcp?notrack=1"),
      request("Mozilla/5.0", { headers: { "sec-fetch-site": "same-origin" } }, "https://spookyparticles.com/api/mcp"),
      request("ClaudeBot/1.0", undefined, "https://spookyparticles.com/api/mcp"),
    ];
    const before = mocks.scheduled.length;
    for (const req of excluded) recordAgentUse(req, "mcp", { tool: "projects", action: "list" });
    process.env.VERCEL_ENV = "preview";
    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_x" } }, "https://spookyparticles.com/api/mcp"), "mcp", { tool: "projects", action: "list" });

    expect(mocks.scheduled.length).toBe(before);
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).not.toHaveBeenCalled();
  });

  it("records our keyed use without sending it to Vercel Analytics", async () => {
    mocks.findApiKeyOwnerByHash.mockResolvedValue({ userId: "our-user" });

    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_ours" } }), "api");
    await runScheduled();

    expect(mocks.findApiKeyOwnerByHash).toHaveBeenCalledOnce();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "api", agent: "claude", who: "ours" },
    });
  });

  it("records another owner's keyed use as outside and sends Vercel Analytics", async () => {
    let ambientContext: { headers: Record<string, string>; url: string } | undefined;
    mocks.findApiKeyOwnerByHash.mockResolvedValue({ userId: "other-user" });
    mocks.track.mockImplementation(async () => {
      const provider = (globalThis as typeof globalThis & { [key: symbol]: { get: () => typeof ambientContext } })[
        Symbol.for("@vercel/request-context")
      ];
      ambientContext = provider.get();
    });
    const req = request(
      "ClaudeBot/1.0",
      {
        headers: {
          authorization: "Bearer sp_other",
          cookie: "session=secret",
          referer: "https://example.com/private?token=secret",
          "x-api-key": "secret",
        },
      },
      "https://spookyparticles.com/api/v1/checkins/private-id?k=v",
    );

    recordAgentUse(req, "api");
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.after).toHaveBeenCalledOnce();

    await runScheduled();

    expect(mocks.track).toHaveBeenCalledOnce();
    expect(mocks.track).toHaveBeenCalledWith(
      "agent_use",
      { door: "api", agent: "claude", who: "outside" },
      { headers: { "user-agent": "SpookyParticles-Server/1.0" } },
    );
    expect(ambientContext).toEqual({
      headers: { "user-agent": "SpookyParticles-Server/1.0" },
      url: "https://spookyparticles.com/agent-door/api",
    });
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "api", agent: "claude", who: "outside" },
    });
  });

  it("records a request without a key as outside", async () => {
    recordAgentUse(request("ClaudeBot/1.0"), "llms_txt");
    await runScheduled();

    expect(mocks.findApiKeyOwnerByHash).not.toHaveBeenCalled();
    expect(mocks.track).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "llms_txt", agent: "claude", who: "outside" },
    });
  });

  it("records a key lookup failure as unknown without sending Vercel Analytics", async () => {
    mocks.findApiKeyOwnerByHash.mockRejectedValue(new Error("database unavailable"));

    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_unknown" } }), "api");
    await runScheduled();

    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "api", agent: "claude", who: "unknown" },
    });
  });

  it("records a key that matches no row as unknown without sending Vercel Analytics", async () => {
    mocks.findApiKeyOwnerByHash.mockResolvedValue(null);

    recordAgentUse(request("ClaudeBot/1.0", { headers: { authorization: "Bearer sp_missing" } }), "api");
    await runScheduled();

    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "api", agent: "claude", who: "unknown" },
    });
  });

  it.each([
    ["monitor user agent", request("SpookyParticles-Monitor/1.0")],
    ["monitor header", request("ClaudeBot/1.0", { headers: { "X-Spooky-Monitor": "1" } })],
    ["notrack query", request("ClaudeBot/1.0", undefined, "https://spookyparticles.com/llms.txt?notrack=1")],
    ["uptime user agent", request("Acme-Uptime/1.0")],
    ["healthcheck user agent", request("Healthcheck-Agent/1.0")],
  ])("does not count the %s", (_label, req) => {
    recordAgentUse(req, "llms_txt");

    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).not.toHaveBeenCalled();
  });

  it("counts spooky fixer requests", async () => {
    recordAgentUse(request("Spooky-Fixer/1.0"), "llms_txt");
    await runScheduled();

    expect(mocks.track).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
  });

  it("does not count outside production", () => {
    process.env.VERCEL_ENV = "preview";

    recordAgentUse(request("ClaudeBot/1.0"), "llms_txt");

    expect(mocks.after).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).not.toHaveBeenCalled();
  });

  it("does not throw when Vercel Analytics throws", async () => {
    mocks.track.mockImplementation(() => {
      throw new Error("analytics unavailable");
    });

    expect(() => recordAgentUse(request("ClaudeBot/1.0"), "llms_txt")).not.toThrow();
    await expect(runScheduled()).resolves.toBeUndefined();
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
  });
});
