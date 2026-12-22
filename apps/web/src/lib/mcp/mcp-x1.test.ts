import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";
import { buildMcpToolSurface, MCP_TOOL_MAPPINGS } from "./consolidation";
import { handleMessage, ToolError, type Tool, type ToolRegistry } from "./protocol";
import { toolsFor } from "./tools";

const actors = [
  { userId: "u", via: "api_key", scopes: ["read"], label: "read" },
  { userId: "u", via: "api_key", scopes: ["read", "approve"], label: "read-approve" },
  { userId: "u", via: "api_key", scopes: ["read", "write"], label: "read-write" },
  { userId: "u", via: "api_key", scopes: ["read", "write", "approve"], label: "full" },
] satisfies Actor[];

const expectedMappedActions = {
  whats_broken: { core: "breaks", action: "current" },
  list_breaks: { core: "breaks", action: "list" },
  list_projects: { core: "projects", action: "list" },
  project_status: { core: "projects", action: "status" },
  claim_break: { core: "fixes", action: "claim" },
  send_to_agent: { core: "fixes", action: "send" },
  confirm_fix: { core: "fixes", action: "confirm" },
  did_my_push_land: { core: "releases", action: "push_status" },
  commit_outcome: { core: "releases", action: "commit_outcome" },
  list_jobs: { core: "watches", action: "list" },
  create_job: { core: "watches", action: "create" },
  update_job: { core: "watches", action: "update" },
  retire_job: { core: "watches", action: "retire" },
  restore_job: { core: "watches", action: "restore" },
  set_job_public_status: { core: "watches", action: "set_public" },
  get_alert_settings: { core: "alerts", action: "get" },
  update_alert_settings: { core: "alerts", action: "update" },
  send_test_alert: { core: "alerts", action: "test" },
} as const;

const coreNames = ["breaks", "projects", "fixes", "releases", "watches", "alerts"];
const rpc = (name: string, args?: Record<string, unknown>, id = 1) => ({
  jsonrpc: "2.0", id, method: "tools/call", params: { name, ...(args === undefined ? {} : { arguments: args }) },
});

function inertTools(actor: Actor): ToolRegistry {
  return Object.fromEntries(Object.entries(toolsFor(actor)).map(([oldName, definition]) => [oldName, {
    ...definition,
    validate: vi.fn(() => null),
    run: vi.fn(async (input: Record<string, unknown>) => ({ oldName, input })),
  }])) as ToolRegistry;
}

function branches(tool: Tool) {
  return (tool.inputSchema as typeof tool.inputSchema & { oneOf: Array<{
    type: "object";
    properties: Record<string, unknown> & { action: { type: "string"; const: string } };
    required: string[];
    additionalProperties: false;
  }> }).oneOf;
}

describe("MCP X1 consolidated surface", () => {
  it("MCP_TOOL_MAPPINGS has 93 unique old names, 18 mapped actions, and 75 alias-only names", () => {
    const fullLegacyNames = Object.keys(toolsFor(actors[3])).sort();
    const mappingNames = Object.keys(MCP_TOOL_MAPPINGS).sort();
    const mapped = Object.fromEntries(Object.entries(MCP_TOOL_MAPPINGS).filter((entry) => entry[1] !== null));

    expect(mappingNames).toEqual(fullLegacyNames);
    expect(new Set(mappingNames).size).toBe(93);
    expect(mapped).toEqual(expectedMappedActions);
    expect(Object.keys(mapped)).toHaveLength(18);
    expect(Object.values(MCP_TOOL_MAPPINGS).filter((value) => value === null)).toHaveLength(75);
    const mappedValues = Object.values(mapped) as Array<{ core: string; action: string }>;
    expect(new Set(mappedValues.map((value) => `${value.core}.${value.action}`)).size).toBe(18);
  });

  it("buildMcpToolSurface(toolsFor(actor)).listed has exactly six core names, no old name, and only allowed action branches for every keyed scope", () => {
    const expectedActionCounts = [10, 10, 18, 18];
    for (const [actorIndex, actor] of actors.entries()) {
      const legacy = inertTools(actor);
      const surface = buildMcpToolSurface(legacy);
      const legacyNames = new Set(Object.keys(legacy));

      expect(Object.keys(surface.listed)).toEqual(coreNames);
      expect(Object.keys(surface.listed)).toHaveLength(6);
      expect(Object.keys(surface.listed).some((name) => legacyNames.has(name))).toBe(false);
      expect(Object.values(surface.listed).reduce((count, tool) => count + branches(tool).length, 0)).toBe(expectedActionCounts[actorIndex]);

      for (const coreName of coreNames) {
        const expected = Object.entries(expectedMappedActions)
          .filter(([oldName, mapping]) => mapping.core === coreName && legacyNames.has(oldName))
          .map(([oldName, mapping]) => ({ oldName, action: mapping.action }));
        const actualBranches = branches(surface.listed[coreName]);
        expect(actualBranches.map((branch) => branch.properties.action.const).sort()).toEqual(expected.map((item) => item.action).sort());

        for (const { oldName, action } of expected) {
          const branch = actualBranches.find((candidate) => candidate.properties.action.const === action);
          expect(branch).toBeDefined();
          const { action: _action, ...branchProperties } = branch!.properties;
          expect(branchProperties).toEqual(legacy[oldName].inputSchema.properties);
          expect(branch!.required.slice().sort()).toEqual(["action", ...(legacy[oldName].inputSchema.required ?? [])].sort());
          expect(branch!.additionalProperties).toBe(false);
        }

        const containsWrite = expected.some(({ oldName }) => legacy[oldName].annotations.readOnlyHint === false);
        expect(surface.listed[coreName].annotations.readOnlyHint).toBe(!containsWrite);
      }
    }
  });

  it("aggregates core annotations across every in-scope action", () => {
    const legacy = toolsFor(actors[3]);
    const listed = buildMcpToolSurface(legacy).listed;

    expect(legacy.set_job_public_status.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(listed.watches.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(listed.fixes.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(listed.projects.annotations.readOnlyHint).toBe(true);
  });

  it("all 93 old names remain callable only in their original scopes and none appears in tools/list", () => {
    const everyOldName = Object.keys(toolsFor(actors[3]));
    expect(everyOldName).toHaveLength(93);

    for (const actor of actors) {
      const legacy = inertTools(actor);
      const surface = buildMcpToolSurface(legacy);
      expect(Object.keys(surface.callable).sort()).toEqual([...coreNames, ...Object.keys(legacy)].sort());
      for (const oldName of everyOldName) {
        expect(Object.hasOwn(surface.callable, oldName)).toBe(Object.hasOwn(legacy, oldName));
        if (Object.hasOwn(legacy, oldName)) expect(surface.callable[oldName]).toBe(legacy[oldName]);
        expect(Object.hasOwn(surface.listed, oldName)).toBe(false);
      }
    }
  });

  it("all 18 core actions call the mapped legacy validator and handler with equal results", async () => {
    const legacy = inertTools(actors[3]);
    const surface = buildMcpToolSurface(legacy);
    const resolved = vi.fn();

    for (const [oldName, { core, action }] of Object.entries(expectedMappedActions)) {
      const input = oldName === "update_job"
        ? { job_id: "00000000-0000-0000-0000-000000000000", paused: true, pausedUntil: "2027-01-01T00:00:00Z" }
        : {};
      const response = await handleMessage(rpc(core, { action, ...input }), surface, { onResolvedToolCall: resolved });
      expect(response).toMatchObject({ result: { structuredContent: { oldName, input } } });
      expect(legacy[oldName].validate).toHaveBeenCalledWith(input);
      expect(legacy[oldName].run).toHaveBeenCalledWith(input);
    }
    expect(resolved.mock.calls.map(([value]) => value)).toEqual(
      Object.values(expectedMappedActions).map(({ core, action }) => ({ tool: core, action })),
    );
  });

  it("missing unknown cross-action and unauthorized input runs no legacy handler", async () => {
    const legacy = inertTools(actors[3]);
    const surface = buildMcpToolSurface(legacy);
    const resolved = vi.fn();
    const invalid = [
      rpc("breaks", {}),
      rpc("breaks", { action: "not_real" }),
      rpc("watches", { action: "create", job_id: "00000000-0000-0000-0000-000000000000" }),
      rpc("not_a_tool", {}),
    ];

    for (const call of invalid) {
      expect(await handleMessage(call, surface, { onResolvedToolCall: resolved })).toMatchObject({ error: { code: -32602 } });
    }
    const readSurface = buildMcpToolSurface(inertTools(actors[0]));
    expect(await handleMessage(rpc("fixes", { action: "send" }), readSurface, { onResolvedToolCall: resolved }))
      .toMatchObject({ error: { code: -32602 } });
    expect(Object.values(legacy).every((tool) => vi.mocked(tool.run).mock.calls.length === 0)).toBe(true);
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(resolved).toHaveBeenCalledWith({ tool: "watches", action: "create" });
  });

  it("core and alias calls interleave in one session and preserve success ToolError and safe unexpected-error results", async () => {
    const legacy = inertTools(actors[3]);
    legacy.whats_broken.run = vi.fn(async () => ({ state: "ok" }));
    legacy.list_breaks.run = vi.fn(async () => { throw new ToolError("expected tool failure"); });
    legacy.list_projects.run = vi.fn(async () => { throw new Error("private provider detail"); });
    const surface = buildMcpToolSurface(legacy);
    const resolved = vi.fn();

    const response = await handleMessage([
      rpc("breaks", { action: "current" }, 1),
      rpc("list_breaks", {}, 2),
      rpc("projects", { action: "list" }, 3),
      rpc("whats_broken", {}, 4),
    ], surface, { onResolvedToolCall: resolved });

    expect(response).toEqual([
      { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: '{"state":"ok"}' }], structuredContent: { state: "ok" } } },
      { jsonrpc: "2.0", id: 2, result: { isError: true, content: [{ type: "text", text: "expected tool failure" }] } },
      { jsonrpc: "2.0", id: 3, result: { isError: true, content: [{ type: "text", text: "Could not reach Spooky Particles data right now." }] } },
      { jsonrpc: "2.0", id: 4, result: { content: [{ type: "text", text: '{"state":"ok"}' }], structuredContent: { state: "ok" } } },
    ]);
    expect(JSON.stringify(response)).not.toContain("private provider detail");
    expect(resolved.mock.calls.map(([value]) => value)).toEqual([
      { tool: "breaks", action: "current" },
      { tool: "list_breaks" },
      { tool: "projects", action: "list" },
      { tool: "whats_broken" },
    ]);
  });

  it("a core write action resolves to its old name's scope check: fixes.send from read and read-plus-approve keys gets the existing scope error and runs no handler", async () => {
    for (const actor of actors.slice(0, 2)) {
      const legacy = inertTools(actor);
      const surface = buildMcpToolSurface(legacy);
      const coreResponse = await handleMessage(rpc("fixes", { action: "send", project: "p", what: "broke" }), surface);
      const aliasResponse = await handleMessage(rpc("send_to_agent", { project: "p", what: "broke" }), surface);

      expect(coreResponse).toEqual(aliasResponse);
      expect(coreResponse).toMatchObject({ error: { code: -32602, message: "Unknown tool" } });
      expect(branches(surface.listed.fixes).map((branch) => branch.properties.action.const)).not.toContain("send");
      expect(Object.values(legacy).every((tool) => vi.mocked(tool.run).mock.calls.length === 0)).toBe(true);
    }
  });
});
