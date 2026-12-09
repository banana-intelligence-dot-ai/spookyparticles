import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";
import { ApiError } from "@/lib/http";

const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), factoryRunsFor: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/factory-panel", async (original) => ({ ...await original<typeof import("@/lib/factory-panel")>(), factoryRunsFor: mocks.factoryRunsFor }));

import { GET as agentsMarkdown } from "@/app/agents.md/route";
import { toolsFor } from "@/lib/mcp/tools";

const actor = { userId: "owner-1", scopes: ["read"], via: "api_key", apiKeyId: "key-1", label: "read key" } as Actor;
const expected = {
  since: "2026-11-24T12:00:00.000Z",
  until: "2026-12-01T12:00:00.000Z",
  days: 7,
  runs: [{ factory: "News", station: "Writer", jobId: "job-1", runId: "run-1", result: "pass", model: "gpt-6", env: "prod", envLabel: "prod", inputTokens: 10, outputTokens: 2, totalTokens: 12, tokenValueUsd: 0.01, usageSource: "ping", startedAt: "2026-12-01T11:59:00.000Z", finishedAt: "2026-12-01T12:00:00.000Z", durationMs: 60_000 }],
  truncated: false,
};

const request = (query = "") => new Request(`https://x.test/api/v1/factory/runs${query}`, { headers: { authorization: "Bearer read-key" } });
type GetRoute = (request: Request, context: undefined) => Promise<Response>;
const getRoute = async () => (await vi.importActual<{ GET: GetRoute }>("./route")).GET;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
  mocks.factoryRunsFor.mockResolvedValue(expected);
});

describe("GET /api/v1/factory/runs", () => {
  it("returns the same caller scoped object as the read MCP tool", async () => {
    const GET = await getRoute();
    const response = await GET(request("?days=7&factory=%20News%20"), undefined);
    const tool = toolsFor(actor).factory_runs;

    expect(response.status).toBe(200);
    expect(tool).toBeDefined();
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.validate({ days: 7, factory: " News " })).toBeNull();
    const rest = await response.json();
    const mcp = await tool.run({ days: 7, factory: " News " });
    expect(rest).toEqual(expected);
    expect(mcp).toEqual(expected);
    expect(rest).toEqual(mcp);
    expect(mocks.factoryRunsFor).toHaveBeenNthCalledWith(1, "owner-1", { days: "7", factory: " News " });
    expect(mocks.factoryRunsFor).toHaveBeenNthCalledWith(2, "owner-1", { days: 7, factory: " News " });
  });

  it("requires an authenticated read actor", async () => {
    const GET = await getRoute();
    mocks.requireActor.mockRejectedValue(new ApiError(401, "unauthenticated", "Sign in or send an API key"));

    const response = await GET(new Request("https://x.test/api/v1/factory/runs"), undefined);

    expect(response.status).toBe(401);
    expect(mocks.factoryRunsFor).not.toHaveBeenCalled();
  });

  it.each(["0", "8", "1.5", "nope"])("returns 400 for days=%s", async (days) => {
    const GET = await getRoute();
    mocks.factoryRunsFor.mockRejectedValueOnce(new ApiError(400, "days", "days: integer from 1 to 7"));
    const response = await GET(request(`?days=${days}`), undefined);
    expect(response.status).toBe(400);
    expect(mocks.factoryRunsFor).toHaveBeenCalledWith("owner-1", { days, factory: null });
  });

  it("returns 400 for a bad factory", async () => {
    const GET = await getRoute();
    mocks.factoryRunsFor.mockRejectedValueOnce(new ApiError(400, "factory", "factory: 1 to 60 characters"));
    const response = await GET(request("?factory=%20"), undefined);
    expect(response.status).toBe(400);
    expect(mocks.factoryRunsFor).toHaveBeenCalledWith("owner-1", { days: null, factory: " " });
  });

  it("validates MCP arguments before calling the shared function", async () => {
    const tool = toolsFor(actor).factory_runs;
    expect(tool.validate({ days: 0 })).toContain("days");
    expect(tool.validate({ days: 8 })).toContain("days");
    expect(tool.validate({ days: 1.5 })).toContain("days");
    expect(tool.validate({ factory: " " })).toContain("factory");
    expect(tool.validate({ extra: true })).toBe("Unexpected tool argument");
    expect(mocks.factoryRunsFor).not.toHaveBeenCalled();
  });
});

it("documents factory runs beside the factory panel as read actions", async () => {
  const response = await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"));
  const lines = (await response.text()).split("\n");
  const panel = lines.findIndex((line) => line.includes("`GET /api/v1/factory`") && line.includes("`factory_panel`") && line.endsWith("| `go` |"));
  const runs = lines.findIndex((line) => line.includes("`GET /api/v1/factory/runs") && line.includes("`factory_runs`") && line.endsWith("| `go` |"));
  expect(panel).toBeGreaterThan(-1);
  expect(runs).toBe(panel + 1);
  expect(lines[panel]).toMatch(/^\| [A-Z][^`]+ \|/);
  expect(lines[runs]).toMatch(/^\| [A-Z][^`]+ \|/);
});
