import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

describe("the logo in the generated images", () => {
  it("draws the home-screen icon on a full-bleed tile (no transparent corners) with the favicon's s.", () => {
    const src = read("./apple-icon.tsx");
    expect(src).toMatch(/<rect width="180" height="180" fill=\{LOGO_TILE\}/);
    expect(src).toContain("MARK.d");
    expect(src).not.toMatch(/strokeDasharray|circle cx="16"/);
  });

  it("puts the lockup, as outlines, in the share image", () => {
    const src = read("./opengraph-image.tsx");
    expect(src).toContain("LOCKUP.d");
    expect(src).not.toMatch(/>\s*spooky particles\s*</);
  });
});
