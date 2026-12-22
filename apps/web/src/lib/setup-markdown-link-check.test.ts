import { describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  after: vi.fn(),
  connection: vi.fn(async () => undefined),
  recordAgentUse: vi.fn(),
}));

vi.mock("next/server", () => ({ after: routeMocks.after, connection: routeMocks.connection }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: routeMocks.recordAgentUse }));

import type { Actor } from "@/lib/actor";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import { toolsFor } from "@/lib/mcp/tools";
import { setupMarkdown } from "./setup-markdown";
import { GET as agentsMarkdown } from "@/app/agents.md/route";

const actor: Actor = { userId: "user-1", via: "api_key", scopes: ["read"], label: "test" };
describe("setup markdown link check instructions", () => {
  it("advertises the check in setup.md and agents.md", async () => {
    const setup = setupMarkdown();
    const agents = await (await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"))).text();
    expect(setup).toMatch(/link-check/);
    expect(setup).not.toMatch(/`link_check`/);
    expect(agents).toMatch(/link-check/);
    expect(agents).toMatch(/link_check/);
  });

  it("lists only the consolidated MCP tools", () => {
    const body = setupMarkdown();
    expect(body).toContain("`breaks`, `projects`, `fixes`, `releases`, `watches` and `alerts`");
    expect(body).not.toContain("`link_check`");
    expect(body).not.toContain("`factory_runs`");
  });

  it("derives the documented count from the consolidated surface", () => {
    const body = setupMarkdown();
    const actual = Object.keys(buildMcpToolSurface(toolsFor(actor)).listed).length;
    expect(body).toContain(`${actual === 6 ? "Six" : actual} tools:`);
  });
});
