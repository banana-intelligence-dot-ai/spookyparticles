import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HomeFooterLinks } from "./home-footer-links";

const page = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

const EXPECTED_SUBLINE = "Spooky automatically sends failed deploys and missed jobs to your agent, then checks the fix went live.";

const EXPECTED_LINKS = [
  ["GitHub", "https://github.com/banana-intelligence-dot-ai/spookyparticles"],
  ["Privacy", "/privacy"],
  ["Terms", "/terms"],
  ["Security", "/.well-known/security.txt"],
  ["For agents", "/setup.md"],
  ["Error guides", "/vercel-errors"],
  ["Contact", "mailto:hello@spookyparticles.com"],
] as const;

describe("the homepage footer", () => {
  it("uses the wider hero subline exactly", () => {
    expect(page).toContain(`sub: "${EXPECTED_SUBLINE}"`);
  });

  it("renders the seven site links", () => {
    const html = renderToStaticMarkup(createElement(HomeFooterLinks));
    const links = [...html.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)].map((match) => ({
      href: match[1].match(/href="([^"]+)"/)?.[1],
      label: match[2],
    }));

    expect(html).toContain('<nav aria-label="Site"');
    expect(links.map((link) => [link.label, link.href])).toEqual(EXPECTED_LINKS);
    expect(page).toMatch(/<Trace \/>[\s\S]*<WaysIn[\s\S]*<footer[\s\S]*<HomeFooterLinks \/>/);
  });

  it("keeps every link whole, 44 px tall on mobile and visibly focusable", () => {
    const html = renderToStaticMarkup(createElement(HomeFooterLinks));
    const linkClasses = [...html.matchAll(/<a\b[^>]*class="([^"]+)"[^>]*>/g)].map((match) => match[1]);

    expect(linkClasses).toHaveLength(EXPECTED_LINKS.length);
    for (const classes of linkClasses) {
      expect(classes).toContain("whitespace-nowrap");
      expect(classes).toContain("min-h-11");
      expect(classes).toContain("min-[821px]:min-h-8");
      expect(classes).toContain("focus-visible:ring-1");
      expect(classes).toContain("focus-visible:ring-accent");
    }
    expect(html).toContain("flex-wrap");
    expect(html).not.toContain("pointer-events-none");
  });

  it("does not use an em dash or en dash", () => {
    expect(page).not.toMatch(/[\u2014\u2013]/);
  });
});
