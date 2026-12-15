import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
const heroJobLinks = readFileSync(new URL("./hero-job-links.tsx", import.meta.url), "utf8");
const openGraphImage = readFileSync(new URL("../opengraph-image.tsx", import.meta.url), "utf8");

const EXPECTED_SUBLINE = "Spooky automatically sends failed deploys and missed jobs to your agent, then checks the fix went live.";

describe("the homepage headline", () => {
  it("uses the approved headline on the page and social image", () => {
    expect(page).toContain('h1: ["Nothing you ship", "breaks quietly."]');
    expect(openGraphImage).toContain(">Nothing you ship<");
    expect(openGraphImage).toContain(">breaks quietly.<");
  });

  it("removes the old headline from the page and social image", () => {
    expect(page).not.toContain("realize it");
    expect(openGraphImage).not.toContain("realize it");
  });

  it("keeps the subline, and the job links in the footer", () => {
    expect(page).toContain(`sub: "${EXPECTED_SUBLINE}"`);
    expect(heroJobLinks).toContain("HERO_JOB_LINKS");
    expect(page).toMatch(/<footer[\s\S]*<HeroJobLinks \/>/);
  });
});
