/** H8: the free local scan is on every page an agent or a searcher reads first, and the README anchor those pages link to exists. */
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {}, after: () => {} }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => {} }));

import { setupMarkdown } from "./setup-markdown";

const CMD = "npx github:banana-intelligence-dot-ai/spookyparticles#v0.1.0 scan";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the scan command in the docs", () => {
  it("is in setup.md and agents.md", async () => {
    expect(setupMarkdown()).toContain(CMD);
    const { GET } = await import("../app/agents.md/route");
    const body = await (await GET(new Request("https://spookyparticles.com/agents.md"))).text();
    expect(body).toContain(CMD);
    // Running downloaded code waits for the human: the row is say back, never go.
    expect(body).toMatch(/spookyparticles#v0\.1\.0 scan` in the repo \| `say back` \|/);
  });

  it("is on both cron answer pages, next to a README link that resolves", () => {
    for (const page of ["../../content/cron-job-monitoring-tool-for-vercel.md", "../../content/vercel-cron-job-monitoring.md"]) {
      const text = read(page);
      expect(text).toContain(CMD);
      expect(text).toContain("spookyparticles#scan-scheduled-jobs");
    }
    expect(read("../../../../README.md")).toContain("## Scan scheduled jobs");
  });
});
