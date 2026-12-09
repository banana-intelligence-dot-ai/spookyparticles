import { expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));
vi.mock("next/server", () => ({ connection: async () => undefined }));

import { GET as agentsMarkdown } from "../app/agents.md/route";
import { setupMarkdown } from "./setup-markdown";

it("documents both quiet reads as go and both writes as say back", async () => {
  const body = await (await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"))).text();
  expect(body).toMatch(/\| Read the quiet window \| `GET \/api\/v1\/quiet`, MCP `quiet_now` \| `go` \|/);
  expect(body).toMatch(/\| Check the quiet window from a shell \| `GET \/api\/v1\/quiet\/check` \| `go` \|/);
  expect(body).toMatch(/\| Set a quiet window \| `POST \/api\/v1\/quiet`, MCP `set_quiet` \| `say back` \|/);
  expect(body).toMatch(/\| End a quiet window early \| `DELETE \/api\/v1\/quiet`, MCP `end_quiet` \| `say back` \|/);
});

it("tells agents in one line to check and wait before heavy work", () => {
  const lines = setupMarkdown().split("\n").filter((line) => line.includes("/api/v1/quiet/check"));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/before (?:a |every )(?:build|build,).*Codex run.*test suite.*deploy/i);
  expect(lines[0]).toMatch(/wait if it fails/i);
  expect(lines[0]).not.toMatch(/[\u2013\u2014]/);
});
