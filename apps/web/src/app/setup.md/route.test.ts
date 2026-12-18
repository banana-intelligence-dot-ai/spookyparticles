import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: null as (() => Promise<void>) | null, recordUsage: vi.fn(async (_input: unknown) => {}) }));
vi.mock("next/server", () => ({ connection: async () => {}, after: (fn: () => Promise<void>) => { mocks.after = fn; } }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => {} }));
vi.mock("@/lib/analytics/usage", async (original) => ({ ...await original<typeof import("@/lib/analytics/usage")>(), recordUsage: mocks.recordUsage }));

import { GET } from "./route";
import { setupStartMarkdown } from "@/lib/setup-markdown";

describe("GET /setup.md", () => {
  it("records ref=h2 and serves the Start document", async () => {
    const response = await GET(new Request("https://spookyparticles.com/setup.md?ref=h2"));
    expect(await response.text()).toBe(setupStartMarkdown("h2"));
    await mocks.after?.();
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ event: "setup_md_read", arrival: expect.objectContaining({ ref: "h2", path: "/setup.md" }) }));
  });

  it("drops a dirty ref from the response and event", async () => {
    mocks.recordUsage.mockClear();
    const response = await GET(new Request("https://spookyparticles.com/setup.md?ref=h2%26code%3Dxyz"));
    expect(await response.text()).toBe(setupStartMarkdown());
    await mocks.after?.();
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ arrival: expect.objectContaining({ ref: null, path: "/setup.md" }) }));
  });
});
