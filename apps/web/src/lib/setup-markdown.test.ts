import { beforeEach, describe, expect, it, vi } from "vitest";

const { appUrl } = vi.hoisted(() => ({ appUrl: vi.fn(() => "https://spookyparticles.com") }));
vi.mock("@/lib/env", () => ({ appUrl }));

import { setupMarkdown } from "./setup-markdown";

describe("setup markdown", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("carries a cleaned ref on the start line without changing the untagged copy", () => {
    expect(setupMarkdown("h2")).toContain("SPOOKY_REF=h2 sh scripts/spooky.sh start");
    expect(setupMarkdown()).toContain("   sh scripts/spooky.sh start\n");
    expect(setupMarkdown()).not.toContain("SPOOKY_REF=");
  });

  it("uses the approved device flow when an agent needs write access", () => {
    const body = setupMarkdown();
    expect(body).toContain("run `sh scripts/spooky.sh start --write` and have your human approve write access on screen");
    expect(body).not.toContain("Ask your human to make one under https://spookyparticles.com/app/agents");
  });
});

describe("setup markdown: show checks", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("says how to check a published video show with a fixer_only check-in", () => {
    const body = setupMarkdown();
    const para = body.split("\n\n").find((p) => p.includes("show-check.mjs") && p.includes("fixer_only"));
    expect(para).toBeDefined();
    expect(body).toContain("curl -fsSO https://spookyparticles.com/show-check.mjs && node show-check.mjs");
    expect(body).toContain("ffmpeg");
    expect(body.indexOf("show-check.mjs")).toBeGreaterThan(body.indexOf("For an RSS or Atom feed"));
  });
});

describe("setup markdown: show check link stays secret", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("stores the show check-in link with gh secret set and never prints it", () => {
    const body = setupMarkdown();
    const start = body.indexOf("For a video show");
    const block = body.slice(body.indexOf("```bash", start), body.indexOf("```\n", body.indexOf("```bash", start) + 7));
    expect(block).toContain("gh secret set SPOOKY_SHOW_PING");
    for (const line of block.split("\n")) expect(line.trimEnd()).not.toMatch(/jq -r \.job\.pingUrl$/);
    expect(block).toContain('node show-check.mjs <video> --ping "$SPOOKY_SHOW_PING"');
    expect(block).not.toContain("$PING\"");
  });
});
