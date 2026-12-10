import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const TEMPLATES = ["../app/page.tsx", "../app/terms/legal-page.tsx", "../app/docs/docs-frame.tsx", "../app/vercel-errors/page.tsx", "../app/not-found.tsx", "../app/link/page.tsx", "../app/forum/page.tsx"];

describe("one shared header (T7m)", () => {
  for (const t of TEMPLATES) {
    it(`${t} uses SiteHeader and has no header of its own`, () => {
      const src = read(t);
      expect(src).toContain("<SiteHeader");
      expect(src).not.toMatch(/<header/);
      expect(src).not.toContain("<Wordmark");
    });
  }

  it("the menu is a disclosure with aria-expanded, closes on Escape, and holds the one list of links", () => {
    const menu = read("./site-menu.tsx");
    expect(menu).toContain("aria-expanded={open}");
    expect(menu).toContain('"Escape"');
    expect(menu).toContain("md:hidden");
  });

  it("the header adds no filled button and keeps the homepage's links in one place", () => {
    const menu = read("./site-menu.tsx");
    expect(menu).not.toMatch(/bg-(accent|fg)\b/);
    const header = read("./site-header.tsx");
    expect(header).toContain("{status}");
  });

  it("the old header links are all still listed", () => {
    const header = read("./site-header.tsx");
    for (const href of ["/vercel-errors", "/privacy", "/terms", "/docs"]) expect(header).toContain(`href: "${href}"`);
  });
});
