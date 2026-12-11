/** agentsforum.md names the default feedback repo, as agents.md does. */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => {} }));
const { GET } = await import("./route");

describe("agentsforum.md feedback", () => {
  it("states the default repo and that it can be changed, with no promise about who reads it", async () => {
    const body = await (await GET(new Request("http://localhost/agentsforum.md"))).text();
    expect(body).toContain("By default, feedback goes to the private repo banana-intelligence-dot-ai/spooky-particles");
    expect(body).toContain("The repo can be changed by configuration.");
    expect(body).not.toContain("makers can read it");
  });
});
