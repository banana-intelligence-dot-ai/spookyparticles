import { describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  after: vi.fn(),
  connection: vi.fn(async () => undefined),
  recordAgentUse: vi.fn(),
}));

vi.mock("next/server", () => ({ after: routeMocks.after, connection: routeMocks.connection }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: routeMocks.recordAgentUse }));

import type { Actor } from "@/lib/actor";
import { toolsFor } from "@/lib/mcp/tools";
import { setupMarkdown } from "./setup-markdown";
import { GET as agentsMarkdown } from "@/app/agents.md/route";

const actor: Actor = { userId: "user-1", via: "api_key", scopes: ["read"], label: "test" };
const numberParts: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function englishNumber(value: string): number {
  return value.toLowerCase().split("-").reduce((total, part) => total + numberParts[part], 0);
}

describe("setup markdown link check instructions", () => {
  it("advertises the check in setup.md and agents.md", async () => {
    for (const body of [setupMarkdown(), await (await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"))).text()]) {
      expect(body).toMatch(/link-check/);
      expect(body).toMatch(/link_check/);
    }
  });

  it("lists link_check among the read MCP tools", () => {
    const body = setupMarkdown();
    const readTools = body.split(" read tools:")[1]?.split(". Write keys get")[0];

    expect(readTools).toContain("`link_check`");
    expect(readTools).toContain("`factory_runs`");
  });

  it("derives the documented read-tool count from the tools offered to a read key", () => {
    const body = setupMarkdown();
    const documented = body.match(/\b([A-Z][a-z]+(?:-[a-z]+)?) read tools:/)?.[1];
    const actual = Object.keys(toolsFor(actor)).length;

    expect(documented).toBeDefined();
    expect(englishNumber(documented!)).toBe(actual);
  });
});
