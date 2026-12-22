import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "nfp_SENTINEL_never_store_or_print_0123456789";
const m = vi.hoisted(() => ({ enumRows: [] as Array<{ enumlabel: string }> }));

vi.mock("@/db", async (original) => {
  const real = await original<typeof import("@/db")>();
  return { ...real, getDb: () => ({ execute: async () => ({ rows: m.enumRows }) }) };
});
vi.mock("@/lib/sync", () => ({ resyncHostsQuietlyFor: async () => {} }));
vi.mock("@/lib/agent-listening", () => ({ recordInboxRead: async () => {} }));
vi.mock("@/lib/catches", () => ({ catchesFor: async () => ({ catches: [] }), recordDeploys: async () => {} }));
vi.mock("@/lib/incidents", () => ({ incidentsFor: async () => ({ incidents: [] }), watchedJobs: async () => [] }));
vi.mock("@/lib/projects", async (original) => {
  const real = await original<typeof import("@/lib/projects")>();
  return { ...real, projectsFor: async () => ({
    projects: [{
      id: "project-netlify",
      name: "owner/app",
      kind: "repo",
      host: "Netlify",
      url: null,
      deployments: [{ environment: "production", provider: "Netlify", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z" }],
    }],
    unlinked: [],
    totals: { projects: 1 },
  }),
  projectPageFor: async () => ({
    project: { name: "owner/app" },
    deployments: [{ environment: "production", provider: "Netlify", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z" }],
    domains: [],
  }) };
});
vi.mock("@/lib/push-check", async (original) => {
  const real = await original<typeof import("@/lib/push-check")>();
  return { ...real, pushCheckFor: async () => ({ live: true, deployments: [{ provider: "Netlify", state: "success", sha: "abcdef0" }] }) };
});
vi.mock("@/lib/commit-outcome", async (original) => {
  const real = await original<typeof import("@/lib/commit-outcome")>();
  return { ...real, commitOutcomeFor: async () => ({ sha: "abcdef0", deployed: true, broke: [], fixed: null, minutesToFix: null, provider: "Netlify" }) };
});

import { connectionProvider } from "@/db/schema";
import { connectableProviders, PROVIDER } from "@/app/app/connection-model";
import type { Actor } from "@/lib/actor";
import { deploySeenRows } from "@/lib/commit-outcome";
import { connectionProviderAvailable } from "@/lib/connections";
import { hostLabel } from "@/lib/hosts";
import { dedupeDeployments } from "@/lib/projects";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import { handleMessage } from "@/lib/mcp/protocol";
import { toolsFor } from "@/lib/mcp/tools";

const actor: Actor = { userId: "user-1", via: "api_key", scopes: ["read"], label: "test" };
const rpc = (tool: string, args: Record<string, unknown>, id = 1) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name: tool, arguments: args } });

beforeEach(() => { m.enumRows = []; });

describe("Netlify through the frozen X1 and provider surfaces", () => {
  it("Netlify sites and deploys appear through X1 projects.list and projects.status with no new MCP tool", async () => {
    const expectedSurface = buildMcpToolSurface(toolsFor(actor));
    const listedNames = Object.keys(expectedSurface.listed);
    const response = await handleMessage([
      rpc("projects", { action: "list" }, 1),
      rpc("projects", { action: "status", project: "owner/app" }, 2),
    ], expectedSurface);
    expect(response).toMatchObject([
      { result: { structuredContent: { projects: [{ name: "owner/app", host: "Netlify", lastDeployState: "success" }] } } },
      { result: { structuredContent: { project: "owner/app", deployments: [{ provider: "Netlify", state: "success" }] } } },
    ]);
    expect(Object.keys(expectedSurface.listed)).toEqual(listedNames);
    expect(hostLabel("netlify")).toBe("Netlify");
    expect(dedupeDeployments([
      { environment: "production", label: "production", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z", provider: "Netlify", creator: "netlify", sha: "abcdef0" },
      { environment: "Production", label: "Production", state: "success", url: "https://app.netlify.app", at: "2026-12-20T03:02:00Z", provider: "Netlify", creator: "netlify[bot]", sha: "abcdef0" },
    ])).toHaveLength(1);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it("Netlify deploys appear through X1 releases.push_status and releases.commit_outcome with no new MCP tool", async () => {
    const expectedSurface = buildMcpToolSurface(toolsFor(actor));
    const listedNames = Object.keys(expectedSurface.listed);
    const response = await handleMessage([
      rpc("releases", { action: "push_status", repo: "owner/app", sha: "abcdef0" }, 1),
      rpc("releases", { action: "commit_outcome", repo: "owner/app", sha: "abcdef0" }, 2),
    ], expectedSurface);
    expect(response).toMatchObject([
      { result: { structuredContent: { live: true, deployments: [{ provider: "Netlify", state: "success" }] } } },
      { result: { structuredContent: { sha: "abcdef0", deployed: true, provider: "Netlify" } } },
    ]);
    expect(Object.keys(expectedSurface.listed)).toEqual(listedNames);
    expect(deploySeenRows("user-1", "owner/app", [
      { id: "deploy-netlify", state: "success", createdAt: "2026-12-20T03:02:00Z", sha: "abcdef0" },
      { id: "deploy-failed", state: "failure", createdAt: "2026-12-19T03:02:00Z", sha: "bbbbbbb" },
    ], new Set(), "netlify")).toEqual([
      expect.objectContaining({ name: "deploy.seen", properties: expect.objectContaining({ key: "netlify:deploy-netlify", state: "success" }) }),
      expect.objectContaining({ name: "deploy.seen", properties: expect.objectContaining({ key: "netlify:deploy-failed", state: "failure" }) }),
    ]);
    expect(JSON.stringify(response)).not.toContain(TOKEN);
  });

  it("connection_provider accepts netlify after the add-only migration and public provider labels are complete", async () => {
    expect(connectionProvider.enumValues).toContain("netlify");
    expect(PROVIDER.netlify).toBe("Netlify");
    expect(connectableProviders({ netlifyAvailable: false })).not.toContain("netlify");
    expect(connectableProviders({ netlifyAvailable: true })).toContain("netlify");

    m.enumRows = [];
    expect(await connectionProviderAvailable("netlify")).toBe(false);
    m.enumRows = [{ enumlabel: "netlify" }];
    expect(await connectionProviderAvailable("netlify")).toBe(true);

    const root = resolve(import.meta.dirname, "../..");
    const drizzle = resolve(root, "drizzle");
    const migrationNames = readdirSync(drizzle).filter((name) => /^0042_.*\.sql$/.test(name));
    expect(migrationNames).toHaveLength(1);
    const sql = readFileSync(resolve(drizzle, migrationNames[0]), "utf8").trim();
    expect(sql).toBe('ALTER TYPE "public"."connection_provider" ADD VALUE \'netlify\';');
    expect(readdirSync(resolve(drizzle, "meta"))).toContain("0042_snapshot.json");
    const journal = JSON.parse(readFileSync(resolve(drizzle, "meta/_journal.json"), "utf8")) as { entries: Array<{ idx: number; tag: string }> };
    expect(journal.entries.filter((entry) => entry.idx === 42 && entry.tag === migrationNames[0].replace(/\.sql$/, ""))).toHaveLength(1);
    expect(readFileSync(resolve(root, "../../docs/migrations-log.md"), "utf8")).toContain(migrationNames[0].replace(/\.sql$/, ""));
  });
});
