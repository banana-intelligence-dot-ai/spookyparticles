import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { norm } from "@/lib/claims-check";
import { numberAfter } from "@/lib/claims-source";
import { mcpFullTools, mcpReadTools, mcpWriteTools } from "@/lib/claims-proofs";

// llms.txt states how many MCP tools each key gets. B22e: those counts come from the registry, not from memory.
it("llms.txt tool counts equal the MCP registry", () => {
  const text = norm(readFileSync(path.join(process.cwd(), "src/app/llms.txt/route.ts"), "utf8"));
  expect(numberAfter(text, "mcp server at /api/mcp has")).toBe(mcpReadTools().length);
  expect(numberAfter(text, "write keys get")).toBe(mcpWriteTools().length);
  expect(numberAfter(text, "full control keys get")).toBe(mcpFullTools().length);
});

it("llms.txt says Spooky acts within the rules set in the repo, not that it ships where rules allow", () => {
  const text = norm(readFileSync(path.join(process.cwd(), "src/app/llms.txt/route.ts"), "utf8"));
  expect(text).toContain("spooky acts within the rules set in your repo: the workflow and branch rules you set up.");
  expect(text).not.toContain("ships it only where");
});
