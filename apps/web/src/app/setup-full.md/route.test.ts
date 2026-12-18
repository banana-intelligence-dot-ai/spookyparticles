import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ after: null as (() => Promise<void>) | null, recordUsage: vi.fn(async (_input: unknown) => {}) }));
vi.mock("next/server", () => ({ connection: async () => {}, after: (fn: () => Promise<void>) => { mocks.after = fn; } }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => {} }));
vi.mock("@/lib/analytics/usage", async (original) => ({ ...await original<typeof import("@/lib/analytics/usage")>(), recordUsage: mocks.recordUsage }));

import { setupMarkdown } from "@/lib/setup-markdown";
import { GET } from "./route";

describe("GET /setup-full.md", () => {
  it("records ref=h2 and serves the full tagged document", async () => {
    const response = await GET(new Request("https://spookyparticles.com/setup-full.md?ref=h2"));
    expect(await response.text()).toBe(setupMarkdown("h2"));
    await mocks.after?.();
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ event: "setup_full_md_read", arrival: expect.objectContaining({ ref: "h2", path: "/setup-full.md" }) }));
  });

  it("drops a dirty ref from the response and event", async () => {
    mocks.recordUsage.mockClear();
    const response = await GET(new Request("https://spookyparticles.com/setup-full.md?ref=h2%26code%3Dxyz"));
    expect(await response.text()).toBe(setupMarkdown());
    await mocks.after?.();
    expect(mocks.recordUsage).toHaveBeenCalledWith(expect.objectContaining({ arrival: expect.objectContaining({ ref: null, path: "/setup-full.md" }) }));
  });
});
