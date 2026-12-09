import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PUBLIC_PAGES } from "../sitemap";
import { INCIDENT } from "../_landing/incident";

const root = process.cwd();
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const essay = read("content/fix-loop.md");

/** Pages the essay sends readers to; each links back, so the essay is the hub. */
const HUB = [
  ["/automate-fixes", "content/automate-fixes.md"],
  ["/vibeops", "content/vibeops.md"],
  ["/vercel-monitoring", "content/vercel-monitoring.md"],
  ["/docs/expiry-warnings", "content/docs/expiry-warnings.md"],
  ["/vercel-deployment-failed", "content/vercel-deployment-failed.md"],
  ["/vercel-build-failed", "content/vercel-build-failed.md"],
  ["/vercel-cron-job-not-running", "content/vercel-cron-job-not-running.md"],
  ["/fix-failed-cron-job-automatically", "content/fix-failed-cron-job-automatically.md"],
] as const;

describe("the fix loop essay", () => {
  it("keeps the house copy rules", () => {
    expect(essay).not.toMatch(/[–—]/);
    expect(essay).not.toMatch(/self-healing|heals itself|fixes itself|24\/7|acquire|partner|endorsed|recursive/i);
    expect(essay).not.toMatch(/\b(first|only)\b/i);
  });

  it("says the agent makes the fix and Spooky never changes code", () => {
    expect(essay).toMatch(/Spooky never changes your code/);
    expect(essay).toMatch(/never merges/);
  });

  it("quotes the Nov 9 incident from the real record", () => {
    expect(essay).toContain(INCIDENT.minutesToFix);
    expect(essay).toContain(INCIDENT.cause);
    expect(essay).toContain(`${INCIDENT.failed.seconds} seconds`);
  });

  it("links out to every hub page, and each links back", () => {
    for (const [href, file] of HUB) {
      expect(essay, href).toContain(`](${href})`);
      expect(read(file), file).toMatch(/\]\(\/fix-loop(\?ref=[a-z0-9-]+)?\)/);
    }
  });

  it("is in the sitemap and llms.txt", () => {
    expect(PUBLIC_PAGES.some((p) => p.path === "/fix-loop")).toBe(true);
    expect(read("src/app/llms.txt/route.ts")).toContain("https://spookyparticles.com/fix-loop");
  });
});
