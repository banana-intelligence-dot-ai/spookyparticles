import { expect, test } from "@playwright/test";

const pages = ["/supabase-pg-cron-job-failed-silently", "/vercel-cron-job-not-running", "/ai-agent-skipped-tests"];
for (const width of [390, 1440]) {
  for (const path of pages) {
    test(`no code block scrolls sideways: ${path} at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      const rows = await page.$$eval("pre", (els) => els.map((e) => ({ s: e.scrollWidth, c: e.clientWidth })));
      console.log(`${path} @${width}: ${rows.map((r) => `${r.s}/${r.c}`).join(" ")}`);
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(r.s).toBeLessThanOrEqual(r.c);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}

for (const path of pages) {
  test(`pre innerText and selection equal the source text: ${path}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(path);
    const rows = await page.$$eval("pre", (els) =>
      els.map((e) => {
        const sel = document.getSelection()!;
        const r = document.createRange();
        r.selectNodeContents(e);
        sel.removeAllRanges();
        sel.addRange(r);
        const selected = sel.toString();
        sel.removeAllRanges();
        const text = e.textContent ?? "";
        return { text, inner: (e as HTMLElement).innerText, selected, tab: getComputedStyle(e).tabSize };
      }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.inner).toBe(r.text);
      expect(r.selected).toBe(r.text);
      expect(r.text).not.toContain("\n\n\n");
      expect(r.tab).toBe("2");
    }
    // The YAML block (indented lines) and a long line are among them.
    expect(rows.some((r) => /\n {2,}\S/.test(r.text))).toBe(true);
    expect(rows.some((r) => r.text.split("\n").some((l) => l.length > 60))).toBe(true);
  });
}
