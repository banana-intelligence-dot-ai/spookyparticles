/** The tool list and count in setup.md come from the consolidated MCP surface, so it cannot drift. */
import { describe, expect, it, vi } from "vitest";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import { toolsFor } from "@/lib/mcp/tools";
import { setupMarkdown, setupToolNames } from "./setup-markdown";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));

const names = () => Object.keys(buildMcpToolSurface(toolsFor({ userId: "t", via: "api_key", scopes: ["read", "write", "approve"], label: "t" } as Parameters<typeof toolsFor>[0])).listed);
const line = () => setupMarkdown().split("\n").find((l) => l.startsWith("If you speak MCP"))!;
const quoted = (text: string) => [...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);

describe("setup.md MCP tool lists", () => {
  it("names exactly the six public tools", () => {
    expect(setupToolNames()).toEqual(names());
    const listed = line().match(/tools: (.*?)\. Each call/)?.[1] ?? "";
    expect(quoted(listed)).toEqual(names());
    expect(names()).toEqual(["breaks", "projects", "fixes", "releases", "watches", "alerts"]);
  });
  it("documents actions and scoped availability", () => {
    expect(line()).toContain("Six tools:");
    expect(line()).toContain("Each call includes an `action`");
    expect(line()).toContain("read, write, or full control scope");
  });
});
