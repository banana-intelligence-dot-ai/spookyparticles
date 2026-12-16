import { expect, test } from "@playwright/test";

/**
 * Phone job bars fit their column at any count. Live had 25 fixes: the phone SVG drew 25 bars at 12px + 8px
 * gap (492px) and the right ones were cut off at 390 wide. The tally caps at 25 bars (RECENT_FIXES), so 250 fixes
 * draw 25; with 25 bars the 4px minimum needs a 164px column, below any phone. Default e2e config (feed mocked).
 */
function feed(n: number) {
  return {
    fixed: n,
    loopClosed: n,
    medianMinutes: 80,
    since: "2026-11-10T00:00:00.000Z",
    fixes: Array.from({ length: n }, (_, i) => ({
      id: `f${i}`,
      at: new Date(Date.UTC(2026, 11, 8, 12) - i * 3_600_000).toISOString(),
      what: i % 2 === 0 ? "Scheduled job went quiet" : "Deploy failed",
      minutes: 80,
      agent: true,
      checked: true,
    })),
    more: false,
    checkedAt: "2026-12-09T12:00:00.000Z",
  };
}

for (const width of [390, 320]) {
  for (const n of [1, 25, 250]) {
    test(`phone job bars stay inside the column: ${n} fixes at ${width}px`, async ({ page }) => {
      await page.route("**/api/v1/public/fixes*", (route) => route.fulfill({ json: feed(n) }));
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      await expect(page.locator("header a[href='#live-fixes']")).toHaveText(`${n} ${n === 1 ? "fix" : "fixes"}`);
      // The header count comes from the first (closed-loop) read; the job bars wait for the second (all kinds) read
      // and show the server seed until then (useWatchFixes). Wait for the bars' own data, not the header's.
      await expect(page.locator("ol.watch > li svg.watch-phone[role='img'] rect")).toHaveCount(Math.min(n, 25));
      const m = await page.evaluate(() => {
        const svg = document.querySelector<SVGSVGElement>("ol.watch > li svg.watch-phone[role='img']")!;
        const col = svg.closest(".watch-box")!.getBoundingClientRect();
        const bars = [...svg.querySelectorAll("rect")].map((r) => r.getBoundingClientRect());
        const s = svg.getBoundingClientRect();
        return {
          svgRight: s.right, colRight: col.right, svgLeft: s.left, colLeft: col.left,
          barRight: Math.max(...bars.map((b) => b.right)), count: bars.length,
          minW: Math.min(...bars.map((b) => b.width)), h: Math.round(bars[0].height), sw: document.documentElement.scrollWidth,
        };
      });
      console.log(`${n} fixes @${width}: ${JSON.stringify(m)}`);
      expect(m.count).toBe(Math.min(n, 25)); // the tally shows the newest 25 (RECENT_FIXES)
      expect(m.svgRight).toBeLessThanOrEqual(m.colRight + 0.5);
      expect(m.barRight).toBeLessThanOrEqual(m.colRight + 0.5);
      expect(m.svgLeft).toBeGreaterThanOrEqual(m.colLeft - 0.5);
      expect(m.minW).toBeGreaterThanOrEqual(4);
      expect(m.h).toBe(40);
      expect(m.sw).toBeLessThanOrEqual(width);
    });
  }
}
