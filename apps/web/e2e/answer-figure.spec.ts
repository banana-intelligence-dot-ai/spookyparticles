import { readFileSync } from "node:fs";
import path from "node:path";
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

/** T3c: the three-row figure on /supabase-pg-cron-job-failed-silently, its marked ping line, and its one action. */
const PG = "/supabase-pg-cron-job-failed-silently";
for (const width of [320, 390, 1440]) {
  test(`pg_cron three-row figure fits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(PG);
    const fig = page.locator("figure.trace-figure");
    await expect(fig).toHaveCount(1);
    await expect(fig).toContainText("Example");
    for (const label of ["Success", "Error", "Skipped or never started"]) await expect(fig).toContainText(label);
    const m = await fig.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, page: document.documentElement.scrollWidth <= window.innerWidth }));
    console.log(`@${width}: pg_cron figure ${m.sw}/${m.cw}`);
    expect(m.sw).toBe(m.cw);
    if (width >= 360) expect(m.page).toBe(true);
  });
}

test("pg_cron: the ping line is marked, and Copy gives the exact source text", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(PG);
  const marked = page.locator("pre [data-mark]");
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText("perform net.http_get");
  const shown = await page.locator("pre code").first().evaluate((el) => el.textContent);
  await page.getByRole("button", { name: "Copy code" }).first().click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(shown);
  expect(copied).toContain("perform net.http_get(");
});

test("pg_cron: the action goes to Schedules with no ref", async ({ page }) => {
  await page.goto(PG);
  const link = page.getByRole("link", { name: "Get a check-in link" });
  await expect(link).toHaveCount(1);
  expect(await link.getAttribute("href")).toBe("/app/jobs");
});

/** T3b: the skip-guard figure on /ai-agent-skipped-tests, and the Install anchor under its intro. */
const SKIP = "/ai-agent-skipped-tests";
const RUN = JSON.parse(readFileSync(path.join(__dirname, "../content/figures/skip-guard-run.json"), "utf8")) as { diff: { added: { text: string } } };
for (const [width, scale] of [[390, 100], [390, 125], [1440, 100]] as const) {
  test(`skip-guard figure fits at ${width} and ${scale}% text`, async ({ page }) => {
    // 125% text is emulated as T7m does: a viewport 1/1.25 as wide plus a 125% root font (390 becomes 312).
    await page.setViewportSize({ width: Math.round((width * 100) / scale), height: 900 });
    await page.goto(SKIP);
    if (scale !== 100) await page.evaluate((s) => void (document.documentElement.style.fontSize = `${s}%`), scale);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const fig = page.locator("figure");
    await expect(fig).toHaveCount(1);
    await expect(fig).toContainText("Example from a real run");
    await expect(fig).toContainText(RUN.diff.added.text.trim());
    const m = await fig.evaluate((el) => {
      const box = el.getBoundingClientRect();
      return {
        sw: el.scrollWidth,
        cw: el.clientWidth,
        inside: [...el.querySelectorAll("p, span")].every((n) => { const r = n.getBoundingClientRect(); return r.left >= box.left - 1 && r.right <= box.right + 1; }),
        page: document.documentElement.scrollWidth === document.documentElement.clientWidth,
      };
    });
    console.log(`@${width}/${scale}%: skip-guard figure ${m.sw}/${m.cw}, page ${m.page}`);
    expect(m.sw).toBe(m.cw);
    expect(m.inside).toBe(true);
    expect(m.page).toBe(true);
  });
}

/** T3d: the annotation's `:<line>` never breaks inside the number, and the page does not scroll sideways. 312 is 390 at 125% text. */
for (const [width, scale] of [[375, 100], [390, 100], [390, 125]] as const) {
  test(`skip-guard figure keeps :<line> on one line at ${width} and ${scale}% text`, async ({ page }) => {
    await page.setViewportSize({ width: Math.round((width * 100) / scale), height: 900 });
    await page.goto(SKIP);
    if (scale !== 100) await page.evaluate((s) => void (document.documentElement.style.fontSize = `${s}%`), scale);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const line = page.locator("figure [data-line]");
    await expect(line).toHaveCount(1);
    await expect(line).toHaveText(/^:\d+$/);
    const m = await line.evaluate((el) => ({
      rects: el.getClientRects().length,
      page: document.documentElement.scrollWidth === document.documentElement.clientWidth,
    }));
    expect(m.rects).toBe(1);
    expect(m.page).toBe(true);
  });
}

test("the Install link lands on the workflow snippet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(SKIP);
  const link = page.getByRole("link", { name: "Install", exact: true });
  await expect(link).toHaveCount(1);
  expect(await link.getAttribute("href")).toBe("#install");
  await link.click();
  expect(new URL(page.url()).hash).toBe("#install");
  const heading = page.locator("h2#install");
  await expect(heading).toHaveText("How do I add the test guard?");
  await expect(heading).toBeInViewport();
  await expect(page.locator("pre", { hasText: "packages/test-guard@" }).first()).toBeInViewport();
});
