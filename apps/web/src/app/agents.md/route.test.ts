/** agents.md keeps the shared section order across Nate's apps, with Feedback and Forum before Fresh. */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => {} }));
const { GET } = await import("./route");

describe("agents.md sections", () => {
  it("has every section in the shared order", async () => {
    const body = await (await GET(new Request("https://spookyparticles.com/agents.md"))).text();
    const heads = body.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3));
    expect(heads).toEqual(["Say it", "Listen", "Do", "Never", "Feedback", "Forum", "Fresh"]);
    expect(body).toMatch(/kind: "feedback"/);
    expect(body).toMatch(/A person reviews every tip before it goes public/);
    expect(body).toContain("### README badge");
    expect(body).toContain("[![spooky is watching](https://spookyparticles.com/b/<badgeSlug>.svg)](https://spookyparticles.com/s/<pageSlug>)");
    expect(body).toContain("This repo is haunted by [Spooky](https://spookyparticles.com) 👻. If a job dies, the ghost knows.");
    expect(body).not.toMatch(/[–—]/);
  });

  it("names the default feedback repo and says it can be changed, with no promise about who reads it", async () => {
    const body = await (await GET(new Request("http://localhost/agents.md"))).text();
    expect(body).toContain("By default, feedback goes to the private repo banana-intelligence-dot-ai/spooky-particles");
    expect(body).toContain("The repo can be changed by configuration.");
    expect(body).not.toContain("makers can read it");
  });
});
