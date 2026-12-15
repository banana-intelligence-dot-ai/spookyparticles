import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroJobLinks } from "./hero-job-links";

const page = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");

const EXPECTED_SUBLINE = "Spooky automatically sends failed deploys and missed jobs to your agent, then checks the fix went live.";

const EXPECTED_LINKS = [
  ["Did my push go live", "/check-vercel-deploy-is-live"],
  ["Schedules and check-ins", "/docs/check-ins"],
  ["Expiry warnings", "/docs/expiry-warnings"],
  ["Outcome checks", "/monitor-json-endpoint"],
  ["What agents see", "/docs/markdown-for-agents"],
] as const;

describe("the homepage job links in the footer", () => {
  it("uses the wider hero subline exactly", () => {
    expect(page).toContain(`sub: "${EXPECTED_SUBLINE}"`);
  });

  it("renders five list items in the requested order", () => {
    const html = renderToStaticMarkup(createElement(HeroJobLinks));
    const links = [...html.matchAll(/<a\b([^>]*)>([^<]+)<\/a>/g)].map((match) => ({
      href: match[1].match(/href="([^"]+)"/)?.[1],
      label: match[2],
    }));

    expect(html).toMatch(/<nav[^>]*><ul[^>]*>/);
    expect(html.match(/<li\b/g)).toHaveLength(5);
    expect(links.map((link) => [link.label, link.href])).toEqual(EXPECTED_LINKS);
    expect(page).toMatch(/<Trace \/>[\s\S]*<WaysIn[\s\S]*<footer[\s\S]*<HeroJobLinks \/>/);
  });

  it("keeps every link whole, 44 px tall on mobile and visibly focusable", () => {
    const html = renderToStaticMarkup(createElement(HeroJobLinks));
    const linkClasses = [...html.matchAll(/<a\b[^>]*class="([^"]+)"[^>]*>/g)].map((match) => match[1]);

    expect(linkClasses).toHaveLength(5);
    for (const classes of linkClasses) {
      expect(classes).toContain("whitespace-nowrap");
      expect(classes).toContain("min-h-11");
      expect(classes).toContain("min-[821px]:min-h-8");
      expect(classes).toContain("focus-visible:ring-1");
      expect(classes).toContain("focus-visible:ring-accent");
    }
    expect(html).toContain("gap-x-2");
    expect(html).toContain("min-[821px]:flex-nowrap");
    expect(html).toContain("min-[821px]:gap-x-3");
    expect(html).toContain("min-[821px]:max-w-none");
    expect(html).not.toContain("pointer-events-none");
  });

  it("does not use an em dash or en dash", () => {
    expect(page).not.toMatch(/[\u2014\u2013]/);
  });
});
