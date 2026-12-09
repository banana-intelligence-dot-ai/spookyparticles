import { expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";

const panel = vi.hoisted(() => vi.fn());
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "owner-1", scopes: ["read"], via: "api_key", label: "read key" }) }));
vi.mock("@/lib/factory-panel", async (original) => ({ ...await original<typeof import("@/lib/factory-panel")>(), factoryPanelFor: panel }));

import { GET } from "./route";
import { toolsFor } from "@/lib/mcp/tools";

it("serves the same caller-scoped panel over REST and a read-key MCP tool", async () => {
  const recentRuns = Array.from({ length: 20 }, (_, i) => ({
    status: i ? "ok" : "fail",
    at: new Date(Date.UTC(2026, 10, 30, 12, 0, 20 - i)).toISOString(),
    env: i % 2 ? "prod" : "dev",
    model: i === 1 ? null : "gpt-6",
    metricValue: i === 1 ? null : 20 - i,
    tokenValueUsd: i === 1 ? null : 0.01,
    durationMs: i === 0 || i === 1 ? null : 60_000,
  }));
  const expected = { factories: [{
    name: "News",
    last20ByEnv: { prod: { label: "prod", passRate: null }, dev: { label: "dev", passRate: 1 }, mixed: { label: "dev + prod mixed", passRate: null } },
    last20ByModel: { "gpt-6": { byEnv: { prod: { label: "prod", passRate: null }, dev: { label: "dev", passRate: 1 }, mixed: { label: "dev + prod mixed", passRate: null } } } },
    usage7d: { tokenValueUsd: 0.02, tokenValuePerPassingRun: 0.02, byModel: { "gpt-6": { byEnv: { prod: { label: "prod", tokenValueUsd: null }, dev: { label: "dev", tokenValueUsd: 0.02 }, mixed: { label: "dev + prod mixed", tokenValueUsd: null } } } }, byEnv: { prod: { label: "prod", tokenValueUsd: null }, dev: { label: "dev", tokenValueUsd: 0.02 }, mixed: { label: "dev + prod mixed", tokenValueUsd: null } } },
    stations: [{ recentRuns, lastRun: { env: "dev", envLabel: "dev", durationMs: null, durationNote: "start time looks stale" } }],
  }] };
  panel.mockResolvedValue(expected);
  const response = await GET(new Request("https://x.test/api/v1/factory?factory=News"), undefined);
  expect(response.status).toBe(200);
  const actor = { userId: "owner-1", scopes: ["read"], via: "api_key", label: "read key" } as Actor;
  const tool = toolsFor(actor).factory_panel;
  expect(tool.validate({ factory: "News" })).toBeNull();
  const rest = await response.json();
  const mcp = await tool.run({ factory: "News" });
  expect(rest).toEqual(mcp);
  expect(rest).toEqual(expected);
  expect(rest.factories[0].last20ByEnv.dev).not.toHaveProperty("byModel");
  expect(rest.factories[0].usage7d.byEnv.dev).not.toHaveProperty("byModel");
  expect(rest.factories[0].stations[0].recentRuns).toHaveLength(20);
  expect(rest.factories[0].stations[0].recentRuns[0]).toMatchObject({ status: "fail", metricValue: 20, durationMs: null });
  expect(rest.factories[0].stations[0].recentRuns[1]).toMatchObject({ model: null, metricValue: null, tokenValueUsd: null, durationMs: null });
  expect(new Date(rest.factories[0].stations[0].recentRuns[0].at).getTime()).toBeGreaterThan(new Date(rest.factories[0].stations[0].recentRuns[19].at).getTime());
  expect(rest.factories[0].stations[0].lastRun).toMatchObject({ durationMs: null, durationNote: "start time looks stale" });
  expect(JSON.stringify(rest)).not.toMatch(/"(?:totalUsd|costPerPassingRun|estimatedUsd)":/);
  expect(panel).toHaveBeenNthCalledWith(1, "owner-1", { factory: "News" });
  expect(panel).toHaveBeenNthCalledWith(2, "owner-1", { factory: "News" });
});
