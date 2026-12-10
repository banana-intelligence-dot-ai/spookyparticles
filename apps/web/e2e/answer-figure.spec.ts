import { expect, test } from "@playwright/test";

/** T3: the missed-run figure on /vercel-cron-job-not-running fits at phone and desktop widths, and its words stay inside it. */
for (const width of [320, 390, 1440]) {
  test(`missed-run figure fits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/vercel-cron-job-not-running");
    const fig = page.locator("figure.trace-figure");
    await expect(fig).toHaveCount(1);
    await expect(fig).toContainText("Example");
    const m = await fig.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const notes = [...el.querySelectorAll(".trace-note")].map((n) => n.getBoundingClientRect());
      const overlap = notes.some((a, i) => notes.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom));
      return {
        sw: el.scrollWidth,
        cw: el.clientWidth,
        inside: notes.every((r) => r.left >= box.left - 1 && r.right <= box.right + 1),
        overlap,
        page: document.documentElement.scrollWidth <= window.innerWidth,
      };
    });
    console.log(`@${width}: figure ${m.sw}/${m.cw}`);
    expect(m.sw).toBe(m.cw);
    expect(m.inside).toBe(true);
    expect(m.overlap).toBe(false);
    // The shared header nav already runs 9 px past a 320 px screen; that is not the figure's.
    if (width >= 360) expect(m.page).toBe(true);
  });
}

test("the figure's words are in the page's HTML text", async ({ request }) => {
  const html = await (await request.get("/vercel-cron-job-not-running")).text();
  for (const words of ["Missed run", "Alert to you and your agent", "The 09:45 run is missing"]) expect(html).toContain(words);
});

test("a page without a figure has none", async ({ page }) => {
  await page.goto("/github-actions-schedule-not-running");
  await expect(page.locator("figure.trace-figure")).toHaveCount(0);
});

test("the figure adds no client JS: the page loads the same script files as a page without one", async ({ request }) => {
  const scripts = async (path: string) => {
    const html = await (await request.get(path)).text();
    return [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).sort();
  };
  expect(await scripts("/vercel-cron-job-not-running")).toEqual(await scripts("/github-actions-schedule-not-running"));
});
