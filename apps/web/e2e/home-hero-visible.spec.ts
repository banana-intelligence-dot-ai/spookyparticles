import { expect, test } from "@playwright/test";

/**
 * The hero timeline is visible on first paint whatever script or animation does. Live showed 16 `.trace-dyn`
 * elements at opacity 0 and no animation running (the sweep resets the finished frame to its start, then waits for
 * an observer and animation frames). Rule: every element in the hero is at opacity 0.85 or more after 1 s with no
 * interaction; motion may only add movement on top. Default e2e config; the public feed is mocked.
 */
const FEED = {
  fixed: 4, loopClosed: 4, medianMinutes: 80, since: "2026-11-10T00:00:00.000Z",
  fixes: ["Scheduled job went quiet", "Deploy failed", "Scheduled job went quiet", "Deploy failed"].map((what, i) => ({
    id: `f${i}`, at: `2026-12-0${8 - i}T12:00:00.000Z`, what, minutes: 80, agent: true, checked: true,
  })),
  more: false, checkedAt: "2026-12-09T12:00:00.000Z",
};

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`hero timeline is visible on first paint at ${width}px, with no interaction`, async ({ page }) => {
    await page.route("**/api/v1/public/fixes*", (route) => route.fulfill({ json: FEED }));
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await page.waitForTimeout(1000);
    const dim = await page.evaluate(() => {
      const hero = document.querySelector(".trace");
      if (!hero) return ["no .trace"];
      const out: string[] = [];
      for (const el of [hero, ...hero.querySelectorAll("*")]) {
        // Opacity multiplies down the tree: the effective value is the product up to the hero's own figure.
        let eff = 1;
        for (let n: Element | null = el; n && n !== hero.parentElement; n = n.parentElement) eff *= Number(getComputedStyle(n).opacity);
        if (eff < 0.85) out.push(`${el.tagName}.${String(el.getAttribute("class")).slice(0, 40)} ${eff.toFixed(2)}`);
      }
      return out;
    });
    expect(dim, `dim hero elements: ${dim.join(", ")}`).toEqual([]);
  });
}
