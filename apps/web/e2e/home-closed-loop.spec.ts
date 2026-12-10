/**
 * Homepage, brief T1: the closed loop leads, the page stays under 500 words, and the copy prompt is one row on phones.
 * Run against `next build && next start` with the public fixes feed mocked, so no database is needed.
 */
import { expect, test, type Page } from "@playwright/test";

const PROMPT = "Fetch and follow the instructions at https://spookyparticles.com/setup.md to set up Spooky Particles for me.";

const fix = (n: number, kind: "both" | "agent" | "neither") => ({
  id: `f${n}`,
  at: `2026-12-${String(9 - Math.floor(n / 10)).padStart(2, "0")}T${String(n % 24).padStart(2, "0")}:00:00.000Z`,
  what: "Scheduled job went quiet",
  minutes: 20 + n,
  ...(kind !== "neither" ? { agent: true } : {}),
  ...(kind === "both" ? { checked: true } : {}),
});
const FIXES = [...Array.from({ length: 8 }, (_, i) => fix(i + 1, "both")), fix(20, "agent"), fix(21, "neither")];
const FEED = { fixed: FIXES.length, loopClosed: 8, medianMinutes: 20, since: "2026-11-10T00:00:00.000Z", fixes: FIXES, more: false, checkedAt: "2026-12-09T12:00:00.000Z" };

async function open(page: Page, width: number, height: number) {
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: FEED }));
  await page.setViewportSize({ width, height });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#live-fixes .fix-row", { state: "attached" });
}

test.describe("homepage-words-floor-and-cap", () => {
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`the headline is there and the page is 150 to 500 words at ${w}`, async ({ page }) => {
      await open(page, w, h);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Nothing you ship\s+breaks quietly\./);
      const words = await page.evaluate(() => document.body.innerText.split(/\s+/).filter(Boolean).length);
      console.log(`@${w}: homepage innerText words ${words}`);
      expect(words).toBeGreaterThanOrEqual(150);
      expect(words).toBeLessThanOrEqual(500);
    });
  }

  test("the footer has one Vercel error guides link and no list of error links", async ({ page }) => {
    await open(page, 1440, 900);
    await expect(page.locator("footer a", { hasText: "Vercel error guides" })).toHaveCount(1);
    expect(await page.locator("footer a[href^='/vercel-']").count()).toBe(1);
  });

  test("keeps the sub-line words and exactly one primary sign-in", async ({ page }) => {
    await open(page, 1440, 900);
    const sub = await page.locator(".hero-sub").innerText();
    expect(sub).toContain("automatically");
    expect(await page.locator(".hero-free").innerText()).toContain("Free");
    await expect(page.locator("#sign-in").getByRole("button", { name: /^Continue with GitHub/ })).toHaveCount(1);
  });
});

test("the strip shows five closed-loop rows and hides the rest behind List every fix", async ({ page }) => {
  await open(page, 1440, 900);
  const visible = page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row");
  await expect(visible).toHaveCount(5);
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-agent")).toHaveCount(5);
  expect(await page.locator("header a[href='#live-fixes']").innerText()).toContain("8");
  expect(await page.locator("#fixes-h").innerText()).toContain("8");
  await page.getByRole("button", { name: "List every fix" }).click();
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row")).toHaveCount(FIXES.length);
});

test.describe("copy-prompt-390-and-desktop", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("390x844: the prompt is one row, 9m 48s is on the first screen, and copy puts the full prompt on the clipboard", async ({ page }) => {
    await open(page, 390, 844);
    await expect(page.locator(".paste-pill")).toHaveCount(2);
    const pill = page.locator("#sign-in .paste-pill");
    const m = await page.evaluate(() => {
      const r = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const pill = r(".paste-pill");
      const label = document.querySelector(".paste-pill > span")!.getBoundingClientRect();
      const mark = r(".paste-pill kbd");
      return {
        pillH: pill.height,
        sameRow: Math.abs(label.top + label.height / 2 - (mark.top + mark.height / 2)) < 4,
        codeShown: getComputedStyle(document.querySelector(".paste-pill code")!).display !== "none",
        countBottom: ([...document.querySelectorAll(".trace-count")].map((e) => e.getBoundingClientRect()).find((b) => b.height > 0) ?? { bottom: Infinity }).bottom,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      };
    });
    console.log(`390: pill ${Math.round(m.pillH)}px, 9m 48s bottom ${Math.round(m.countBottom)}`);
    expect(m.pillH).toBeLessThanOrEqual(56);
    expect(m.sameRow).toBe(true);
    expect(m.codeShown).toBe(false);
    expect(m.countBottom).toBeLessThanOrEqual(844);
    expect(m.sw).toBe(m.cw);
    expect(await page.locator(".trace-count").first().innerText()).toMatch(/^9[\s\S]*48/);

    await pill.click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(PROMPT);
  });

  test("1440: the hero keeps its desktop layout (measurements for the PR)", async ({ page }) => {
    await open(page, 1440, 900);
    const m = await page.evaluate(() => {
      const r = (sel: string) => {
        const b = document.querySelector(sel)!.getBoundingClientRect();
        return [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)];
      };
      return { h1: r(".hero-h"), side: r(".hero-side"), ways: r(".hero-ways"), trace: r(".hero .trace"), pill: r(".paste-pill") };
    });
    console.log(`1440 hero boxes [left, top, width, height]: ${JSON.stringify(m)}`);
    expect(m.ways[0]).toBeGreaterThan(m.h1[0]);
    expect(m.trace[1]).toBeGreaterThan(m.ways[1]);
  });
});
