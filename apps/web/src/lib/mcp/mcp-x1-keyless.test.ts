import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlerRuns: [] as Array<{ name: string; run: ReturnType<typeof vi.fn> }>,
}));

vi.mock("next/server", () => ({ connection: async () => undefined, after: vi.fn() }));

vi.mock("./tools", async (original) => {
  const real = await original<typeof import("./tools")>();
  return {
    ...real,
    toolsFor: (...args: Parameters<typeof real.toolsFor>) => {
      const registry = real.toolsFor(...args);
      for (const [name, tool] of Object.entries(registry)) {
        const run = vi.fn(tool.run);
        tool.run = run;
        mocks.handlerRuns.push({ name, run });
      }
      return registry;
    },
  };
});

import { POST } from "@/app/api/mcp/route";
import { MCP_TOOL_MAPPINGS } from "./consolidation";
import { describeTools } from "./keyless";

let ip = 0;
const rpc = (name: string, action: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name, arguments: { action } },
});

beforeEach(() => {
  mocks.handlerRuns.length = 0;
});

it("every core action is refused keyless through resolve and run with zero handler calls", async () => {
  const actions = Object.entries(MCP_TOOL_MAPPINGS)
    .filter((entry): entry is [string, Exclude<(typeof entry)[1], null>] => entry[1] !== null)
    .map(([oldName, mapping]) => ({ oldName, ...mapping }));
  expect(actions).toHaveLength(18);

  const keyless = describeTools();
  for (const { core, action } of actions) {
    const response = await POST(new Request("https://spookyparticles.com/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip}` },
      body: JSON.stringify(rpc(core, action)),
    }), undefined);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "A Bearer agent key is required" });

    const tool = keyless[core];
    let resolved: unknown = null;
    let resolveThrew = false;
    try {
      resolved = tool.resolve?.({ action });
    } catch {
      resolveThrew = true;
    }
    if (!resolveThrew) expect(resolved).toBeNull();
    await expect(tool.run({ action })).rejects.toThrow();
  }

  for (const { oldName } of actions) {
    const handlerSpies = mocks.handlerRuns.filter((handler) => handler.name === oldName).map((handler) => handler.run);
    expect(handlerSpies.length, oldName).toBeGreaterThan(0);
    for (const handlerSpy of handlerSpies) expect(handlerSpy, oldName).not.toHaveBeenCalled();
  }
});
