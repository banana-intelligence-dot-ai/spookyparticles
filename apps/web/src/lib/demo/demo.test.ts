import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(async () => undefined),
  after: vi.fn<(callback: () => Promise<void>) => void>(),
  afterCallbacks: [] as (() => Promise<void>)[],
  recordAgentUse: vi.fn(),
  recordUsage: vi.fn(async () => undefined),
  findApiKeyOwnerByHash: vi.fn(),
  track: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection, after: mocks.after }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: mocks.recordAgentUse }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: mocks.recordUsage }));
vi.mock("@/lib/api-keys", () => ({
  findApiKeyByHash: vi.fn(),
  findApiKeyOwnerByHash: mocks.findApiKeyOwnerByHash,
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));
vi.mock("@vercel/analytics/server", () => ({ track: mocks.track }));

import { POST as liveMcp } from "@/app/api/mcp/route";
import { GET as demoIndex } from "@/app/api/v1/demo/route";
import { GET as demoIncidentsRoute } from "@/app/api/v1/demo/incidents/route";
import { GET as demoConfirmRoute } from "@/app/api/v1/demo/confirm/route";
import { GET as demoMcpGet, POST as demoMcp } from "@/app/api/mcp/demo/route";
import { GET as agentsMarkdown } from "@/app/agents.md/route";
import { GET as llmsText } from "@/app/llms.txt/route";
import { fixVerdict, formatFixCheckText } from "@/lib/confirm-fix-core";
import { demoConfirm, demoIncidents, demoWhatsBroken, SAMPLE_NOTE } from "./responses";
import { DEMO_PROJECT, demoCheckedAt, demoReadAt, sampleBrokenIncident, sampleFixture } from "./fixture";
import { formatWhatsBroken } from "@/lib/whats-broken";
import type { FixCheck } from "@/lib/confirm-fix-core";
import type { IncidentsReport } from "@/lib/incidents-core";

const origin = "https://spookyparticles.com";
const request = (pathname: string, init?: RequestInit) => new Request(`${origin}${pathname}`, init);
const rpc = (method: string, params?: object, step: "broken" | "fixed" = "broken") => request(`/api/mcp/demo?step=${step}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterCallbacks.length = 0;
  mocks.after.mockImplementation((callback) => { mocks.afterCallbacks.push(callback); });
  vi.stubEnv("VERCEL_ENV", "");
});

describe("sample fixture through live pure functions", () => {
  it("models one failed production deploy followed by a READY fix deploy at fixed times", () => {
    expect(DEMO_PROJECT).toBe("spooky-demo/sample-shop");
    expect(sampleFixture.deployments.map((deploy) => deploy.state)).toEqual(["ERROR", "READY"]);
    expect(sampleFixture.deployments[0]).toMatchObject({ environment: "production", cause: expect.stringContaining("Module not found") });
    expect(sampleFixture.deployments[1].commit.message).toMatch(/fix/i);
    expect(sampleFixture.deployments.every((deploy) => Number.isFinite(Date.parse(deploy.at)))).toBe(true);
    expect(JSON.stringify(sampleFixture)).not.toContain(String(Date.now()));
  });

  it("uses a reserved-domain inspector link that cannot look like a real account", () => {
    expect(sampleBrokenIncident.inspectorUrl).toMatch(/^https:\/\/example\.com\//);
    expect(sampleBrokenIncident.inspectorUrl).not.toContain("vercel.com");
  });

  it("returns the exact incident report and whats_broken result made by shared live formatters", () => {
    const report = demoIncidents("broken");
    const liveReport: IncidentsReport = {
      incidents: [sampleBrokenIncident],
      checkedAt: demoCheckedAt("broken"),
      repoRefreshed: false,
      note: SAMPLE_NOTE,
    };
    expect(report).toEqual({ ...liveReport, claims: [], demo: true });
    expect(demoWhatsBroken("broken")).toEqual({ ...formatWhatsBroken(liveReport, [], []), demo: true, note: SAMPLE_NOTE });
  });

  it("returns the exact fix checks made by fixVerdict and formatFixCheckText", () => {
    for (const step of ["broken", "fixed"] as const) {
      const incidents = step === "broken" ? [sampleBrokenIncident] : [];
      const expected: FixCheck = {
        ...fixVerdict({
          project: DEMO_PROJECT,
          known: true,
          incidents,
          building: [],
          readAt: demoReadAt(step),
          now: Date.parse(demoCheckedAt(step)),
        }),
        checkedAt: demoCheckedAt(step),
      };
      expect(demoConfirm(step)).toEqual({ ...expected, demo: true, note: SAMPLE_NOTE });
      expect(formatFixCheckText(expected)).toContain(step === "broken" ? "still broken" : "fixed");
    }
  });
});

describe("keyless demo HTTP routes", () => {
  it("indexes the scenario, steps, and exact calls without caching", async () => {
    const response = await demoIndex(request("/api/v1/demo"), undefined);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      demo: true,
      note: SAMPLE_NOTE,
      project: DEMO_PROJECT,
      steps: ["broken", "fixed"],
      calls: {
        brokenIncidents: "/api/v1/demo/incidents?step=broken",
        fixedIncidents: "/api/v1/demo/incidents?step=fixed",
        brokenConfirm: "/api/v1/demo/confirm?step=broken",
        fixedConfirm: "/api/v1/demo/confirm?step=fixed",
        confirmText: "/api/v1/demo/confirm?step=fixed&format=text",
        mcp: "/api/mcp/demo",
      },
      timeline: [{ state: "ERROR" }, { state: "READY" }],
      mcpCalls: {
        listTools: { endpoint: "/api/mcp/demo", body: { method: "tools/list" } },
        broken: { endpoint: "/api/mcp/demo?step=broken", body: { params: { name: "whats_broken" } } },
        fixed: { endpoint: "/api/mcp/demo?step=fixed", body: { params: { name: "confirm_fix", arguments: { project: DEMO_PROJECT } } } },
      },
    });
  });

  it.each(["broken", "fixed"] as const)("serves the %s incident and confirm shapes", async (step) => {
    const incidents = await demoIncidentsRoute(request(`/api/v1/demo/incidents?step=${step}`), undefined);
    const confirm = await demoConfirmRoute(request(`/api/v1/demo/confirm?step=${step}`), undefined);
    expect(incidents.status).toBe(200);
    expect(confirm.status).toBe(200);
    expect(incidents.headers.get("cache-control")).toBe("no-store");
    expect(confirm.headers.get("cache-control")).toBe("no-store");
    expect(await incidents.json()).toEqual(demoIncidents(step));
    expect(await confirm.json()).toEqual(demoConfirm(step));
  });

  it("marks the text response as demo data", async () => {
    const response = await demoConfirmRoute(request("/api/v1/demo/confirm?step=fixed&format=text"), undefined);
    const text = await response.text();
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(text).toContain("demo: true");
    expect(text).toContain(`note: ${SAMPLE_NOTE}`);
    expect(text).toContain("Spooky fix check");
  });

  it.each(["/api/v1/demo/incidents", "/api/v1/demo/incidents?step=nope", "/api/v1/demo/confirm?step=nope"])("rejects a bad step for %s", async (pathname) => {
    const call = pathname.includes("confirm") ? demoConfirmRoute : demoIncidentsRoute;
    const response = await call(request(pathname), undefined);
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      demo: true,
      note: SAMPLE_NOTE,
      error: { code: "bad_demo_step", message: "step must be broken or fixed" },
    });
  });
});

describe("keyless demo MCP endpoint", () => {
  it("does not change the live MCP no-key refusal", async () => {
    const response = await liveMcp(request("/api/mcp", { method: "POST" }), undefined);
    expect(response.status).toBe(401);
  });

  it("lists exactly whats_broken and confirm_fix with the live names and schemas", async () => {
    const response = await demoMcp(rpc("tools/list"), undefined);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.result).toMatchObject({ demo: true, note: SAMPLE_NOTE });
    expect(body.result.tools.map((entry: { name: string }) => entry.name)).toEqual(["whats_broken", "confirm_fix"]);
    expect(body.result.tools.every((entry: { description: string }) => /sample data/i.test(entry.description))).toBe(true);
    expect(body.result.tools[0].inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });
    expect(body.result.tools[1].inputSchema).toMatchObject({ required: ["project"], additionalProperties: false });
  });

  it.each([
    ["whats_broken", {}, "broken"],
    ["confirm_fix", { project: DEMO_PROJECT }, "broken"],
    ["confirm_fix", { project: DEMO_PROJECT }, "fixed"],
  ] as const)("calls %s for the %s step and marks structured output as demo", async (name, args, step) => {
    const response = await demoMcp(rpc("tools/call", { name, arguments: args }, step), undefined);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.result.structuredContent).toMatchObject({ demo: true, note: SAMPLE_NOTE });
    if (name === "whats_broken") expect(body.result.structuredContent).toEqual(demoWhatsBroken(step));
    else expect(body.result.structuredContent).toEqual(demoConfirm(step));
  });

  it("labels initialize, ping, and errors as the sample demo endpoint", async () => {
    const initialize = await demoMcp(rpc("initialize", { protocolVersion: "2025-06-18" }), undefined);
    expect(initialize.headers.get("cache-control")).toBe("no-store");
    const initialized = await initialize.json();
    expect(initialized.result.serverInfo.name).toMatch(/demo/i);
    expect(initialized.result.instructions).toMatch(/sample data/i);

    const ping = await demoMcp(rpc("ping"), undefined);
    expect(ping.headers.get("cache-control")).toBe("no-store");
    expect((await ping.json()).result).toMatchObject({ demo: true, note: SAMPLE_NOTE });

    const invalid = await demoMcp(rpc("not/a/method"), undefined);
    expect(invalid.headers.get("cache-control")).toBe("no-store");
    expect((await invalid.json()).error.message).toMatch(/demo endpoint/i);
  });

  it("does not cache method and bad-step responses", async () => {
    const method = await demoMcpGet(request("/api/mcp/demo"), undefined);
    const badStep = await demoMcp(request("/api/mcp/demo?step=nope", { method: "POST", body: "{}" }), undefined);
    expect(method.status).toBe(405);
    expect(method.headers.get("cache-control")).toBe("no-store");
    expect(badStep.status).toBe(400);
    expect(badStep.headers.get("cache-control")).toBe("no-store");
  });

  it.each([DEMO_PROJECT, "sample-shop", "  SPOOKY-DEMO/SAMPLE-SHOP  "])("accepts the live project form %s", async (project) => {
    const response = await demoMcp(rpc("tools/call", { name: "confirm_fix", arguments: { project } }, "fixed"), undefined);
    expect((await response.json()).result.structuredContent.verdict).toBe("fixed");
  });

  it("returns the live unknown_project verdict for every non-sample project", async () => {
    const project = "real-owner/real-production-app";
    const response = await demoMcp(rpc("tools/call", { name: "confirm_fix", arguments: { project } }, "fixed"), undefined);
    const content = (await response.json()).result.structuredContent;
    expect(content).toEqual({
      ...fixVerdict({ project, known: false, incidents: [], building: [], readAt: null, now: Date.parse(demoCheckedAt("fixed")) }),
      checkedAt: demoCheckedAt("fixed"),
      demo: true,
      note: SAMPLE_NOTE,
    });
  });
});

describe("agent discovery and accounting", () => {
  it("links the no-key HTTP and MCP demos from agents.md and llms.txt", async () => {
    for (const response of [await agentsMarkdown(request("/agents.md")), await llmsText(request("/llms.txt"))]) {
      const body = await response.text();
      expect(body).toContain("/api/v1/demo");
      expect(body).toContain("/api/mcp/demo");
    }
  });

  it("states the live key rule with every keyless API exception", async () => {
    const body = await (await agentsMarkdown(request("/agents.md"))).text();
    const rule = "Every API answer is live and needs the person's Spooky key, except these keyless routes: `GET /api/v1/demo`, `GET /api/v1/demo/confirm`, `GET /api/v1/demo/incidents`, `GET /api/v1/public/fixes`, `POST /api/v1/device/start`, `POST /api/v1/device/token`, and `POST /api/v1/checkins/unclaimed`.";
    expect(body.match(new RegExp(rule.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(2);
    expect(body).toContain("The keyless MCP demo is at `/api/mcp/demo`.");
    expect(body).not.toContain("API and MCP calls need the person's Spooky key");
    expect(body).not.toContain("Every answer is live from the API");
  });

  it("defers one anonymous demo row and ignores an Authorization header and Vercel Analytics", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const demoRequest = request("/api/v1/demo", {
      headers: { authorization: "Bearer sp_must_never_be_read", "user-agent": "ClaudeBot/1.0" },
    });
    const response = await demoIndex(demoRequest, undefined);

    expect(response.status).toBe(200);
    expect(mocks.recordAgentUse).not.toHaveBeenCalled();
    expect(mocks.findApiKeyOwnerByHash).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    expect(mocks.recordUsage).not.toHaveBeenCalled();
    expect(mocks.afterCallbacks).toHaveLength(1);

    await mocks.afterCallbacks[0]();
    expect(mocks.recordUsage).toHaveBeenCalledOnce();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "demo", agent: "claude", who: "anonymous" },
    });
    expect(mocks.findApiKeyOwnerByHash).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it.each([
    ["notrack", "/api/v1/demo?notrack=1", {}],
    ["monitor header", "/api/v1/demo", { "x-spooky-monitor": "1" }],
    ["monitor agent", "/api/v1/demo", { "user-agent": "SpookyParticles-Monitor/1.0" }],
  ])("keeps the %s counting skip", async (_name, pathname, headers) => {
    vi.stubEnv("VERCEL_ENV", "production");
    await demoIndex(request(pathname, { headers }), undefined);
    expect(mocks.after).not.toHaveBeenCalled();
  });
});

describe("demo dependency boundary", () => {
  it("starts at every demo route and wrapper and reaches no data or outbound modules except deferred counting", () => {
    const webRoot = path.resolve(__dirname, "../../..");
    const srcRoot = path.join(webRoot, "src");
    const config = ts.readConfigFile(path.join(webRoot, "tsconfig.json"), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, webRoot);
    if (parsed.errors.length) throw new Error(parsed.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"));
    const canonical = ts.sys.useCaseSensitiveFileNames ? (file: string) => file : (file: string) => file.toLowerCase();
    const cache = ts.createModuleResolutionCache(webRoot, canonical, parsed.options);
    const allowedCounter = path.join(srcRoot, "lib/demo/agent-use.ts");
    const seen = new Set<string>();
    const violations: string[] = [];
    const outbound = new Set([
      "lib/alerts/channels.ts", "lib/alerts/email.ts", "lib/github-dispatch.ts", "lib/github-refresh.ts",
      "lib/github-sync.ts", "lib/gmail/client.ts", "lib/providers/github-app.ts", "lib/providers/google.ts",
      "lib/providers/vercel-oauth.ts", "lib/providers/vercel-query.ts", "lib/providers/vercel.ts",
    ].map((file) => path.join(srcRoot, file)));
    const forbidden = (file: string) => file === path.join(srcRoot, "lib/api-keys.ts") ||
      file === path.join(srcRoot, "db/index.ts") || file.startsWith(path.join(srcRoot, "db") + path.sep) || outbound.has(file);

    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      if (file === allowedCounter) return;
      if (forbidden(file)) {
        violations.push(path.relative(srcRoot, file));
        return;
      }
      const source = readFileSync(file, "utf8");
      const imports = ts.preProcessFile(source, true, true).importedFiles.map((entry) => entry.fileName);
      for (const specifier of imports) {
        const resolved = ts.resolveModuleName(specifier, file, parsed.options, ts.sys, cache).resolvedModule;
        if (!resolved || resolved.isExternalLibraryImport) continue;
        visit(path.resolve(resolved.resolvedFileName));
      }
    };

    for (const entry of [
      "app/api/v1/demo/route.ts",
      "app/api/v1/demo/incidents/route.ts",
      "app/api/v1/demo/confirm/route.ts",
      "app/api/mcp/demo/route.ts",
      "lib/demo/http.ts",
    ]) visit(path.join(srcRoot, entry));
    expect(violations).toEqual([]);
  });

  it("uses the shared live job issue classifier", () => {
    const source = readFileSync(path.resolve(__dirname, "../whats-broken.ts"), "utf8");
    expect(source).toContain('from "./checkin-issue"');
    expect(source).not.toMatch(/function issue\s*\(/);
  });
});
