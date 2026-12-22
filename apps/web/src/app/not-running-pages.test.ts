import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FAQ as SPENDING_FAQ } from "./github-actions-spending-limit/faq";
import { FAQ as GITHUB_FAQ } from "./github-actions-schedule-not-running/faq";
import { PUBLIC_PAGES } from "./sitemap";
import { FAQ as VERCEL_FAQ } from "./vercel-cron-job-not-running/faq";

const read = (slug: string) => readFileSync(path.join(__dirname, "../../content", `${slug}.md`), "utf8");
const plain = (md: string) => md.replace(/\*\*/g, "").replace(/`/g, "");

const PAGES = [
  { slug: "vercel-cron-job-not-running", faq: VERCEL_FAQ },
  { slug: "github-actions-schedule-not-running", faq: GITHUB_FAQ },
  { slug: "github-actions-spending-limit", faq: SPENDING_FAQ },
];

describe.each(PAGES)("/$slug", ({ slug, faq }) => {
  const md = read(slug);

  it("has 3 to 5 FAQ answers, each word for word on the page", () => {
    expect(faq.length).toBeGreaterThanOrEqual(3);
    expect(faq.length).toBeLessThanOrEqual(5);
    for (const [, answer] of faq) expect(plain(md), answer).toContain(answer);
  });

  it("tags every link to spookyparticles.com with ref=h2", () => {
    const links = [...md.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
    const ours = links.filter((u) => u.startsWith("/") || u.includes("spookyparticles.com"));
    const bare = [...md.matchAll(/https:\/\/spookyparticles\.com\S*/g)].map((m) => m[0]);
    expect(ours.length).toBeGreaterThan(0);
    for (const u of [...ours, ...bare]) expect(new URL(u, "https://spookyparticles.com").searchParams.get("ref"), u).toBe("h2");
  });

  it("stays at 900 words or fewer, with no em or en dashes", () => {
    expect(md.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(900);
    expect(md).not.toMatch(/[–—]/);
  });

  it("never inlines a ping link", () => {
    expect(md).not.toMatch(/\/api\/ping\/[A-Za-z0-9]/);
    expect(md).toMatch(/SPOOKY_PING_(?:URL|NIGHTLY_BACKUP)/);
  });

  it("is in the sitemap", () => {
    expect(PUBLIC_PAGES.some((p) => p.path === `/${slug}`)).toBe(true);
  });
});

describe("retired PR #19 slugs", () => {
  it("are gone from the routes and the sitemap", () => {
    for (const slug of ["cron-job-monitoring", "github-actions-schedule-monitoring"]) {
      expect(existsSync(path.join(__dirname, slug))).toBe(false);
      expect(PUBLIC_PAGES.some((p) => p.path === `/${slug}`)).toBe(false);
    }
  });
});
