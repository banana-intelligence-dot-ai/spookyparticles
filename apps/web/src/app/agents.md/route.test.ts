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
    expect(body).not.toMatch(/[–—]/);
  });
});
