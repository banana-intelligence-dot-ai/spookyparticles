/**
 * T7m: one-row header on phones. Every route template, at five phone widths and at 100% and 125% root text:
 * the header's children share one row, each link or button is one line, nothing overlaps the wordmark,
 * and the page does not scroll sideways. No outside calls: the public feed is mocked, nothing else is fetched.
 * Runs in the main e2e (playwright.config.ts) and alone with `playwright.home.config.ts` against `next start`.
 */
import { expect, test, type Page } from "@playwright/test";

const FEED = {
  fixed: 245,
  loopClosed: 25,
  medianMinutes: 20,
  since: "2026-11-10T00:00:00.000Z",
  fixes: [{ id: "f1", at: "2026-12-08T12:00:00.000Z", what: "Scheduled job went quiet", minutes: 20, agent: true, checked: true }],
  more: false,
  checkedAt: "2026-12-09T12:00:00.000Z",
};

/** One path per page template: home, answer page, docs, setup explainer, legal, error guides, 404. */
const ROUTES = ["/", "/vercel-cron-job-not-running", "/cronitor-alternative", "/docs", "/docs/quickstart", "/setup-md", "/terms", "/privacy", "/vercel-errors", "/no-such-page-t7m"];
const WIDTHS = [288, 320, 360, 375, 390, 430];
/** Content pages that carry the Menu button below 768 px (the rest have the wordmark alone, or the sign-in button). */
const MENU_PAGES = ["/vercel-cron-job-not-running", "/cronitor-alternative", "/docs", "/docs/quickstart", "/setup-md", "/terms", "/privacy"];

/**
 * Larger text: iOS larger text and page zoom scale every size, but our type is in px, so a 125% root font alone only grows
 * rem spacing. So at 125% the viewport is 1/1.25 as wide (390 -> 312, 360 -> 288) AND the root font is 125%.
 */
async function open(page: Page, path: string, width: number, scale = 100, height = 800) {
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: FEED }));
  await page.setViewportSize({ width: Math.round((width * 100) / scale), height });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("header");
  // The home count briefly adds "updating" while the feed refreshes; measure the settled bar.
  await page.waitForFunction(() => !document.querySelector("header a[href='#live-fixes']")?.textContent?.includes("updating"));
  if (scale !== 100) await page.evaluate((s) => void (document.documentElement.style.fontSize = `${s}%`), scale);
  // Two frames so layout has settled after the font-size change.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

type Metrics = {
  rows: number[];
  multiLine: string[];
  overlaps: string[];
  visible: string[];
  actions: string[];
  sw: number;
  cw: number;
};

/** Everything below is measured on visible elements only (rendered, with a box). */
function measure(page: Page): Promise<Metrics> {
  return page.evaluate(() => {
    const header = document.querySelector("header")!;
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
    };
    const wordmark = header.querySelector<HTMLElement>("a[href='/'], a[href='/app']")!;
    const wm = wordmark.getBoundingClientRect();
    const kids = [...header.children].filter(shown);
    // Same row: vertical centers within 4 px (a 24 px wordmark beside a 44 px button has different tops, one center).
    const rows = kids.map((k) => {
      const r = k.getBoundingClientRect();
      return r.top + r.height / 2;
    });
    const controls = [...header.querySelectorAll<HTMLElement>("a, button")].filter(shown);
    const multiLine: string[] = [];
    const overlaps: string[] = [];
    for (const el of controls) {
      const label = (el.textContent ?? "").trim();
      // The text's own height against its line height, so a 44 px touch target does not count as a second line.
      // Skip screen-reader-only text (the home count carries a long hidden sentence).
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let first: Node | null = null;
      let last: Node | null = null;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.closest(".sr-only") && !el.classList.contains("sr-only")) continue;
        first ??= n;
        last = n;
      }
      if (first && last) {
        range.setStartBefore(first);
        range.setEndAfter(last);
      }
      const cs = getComputedStyle(el);
      const lh = Number.parseFloat(cs.lineHeight) || Number.parseFloat(cs.fontSize) * 1.2;
      const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      const textH = rects.length ? Math.max(...rects.map((r) => r.bottom)) - Math.min(...rects.map((r) => r.top)) : 0;
      if (textH > lh * 1.6) multiLine.push(`${label} (${Math.round(textH)}px vs line ${Math.round(lh)}px)`);
      if (el === wordmark || wordmark.contains(el)) continue;
      const r = el.getBoundingClientRect();
      const hit = r.left < wm.right - 0.5 && r.right > wm.left + 0.5 && r.top < wm.bottom - 0.5 && r.bottom > wm.top + 0.5;
      if (hit) overlaps.push(label);
    }
    return {
      rows,
      multiLine,
      overlaps,
      visible: controls.map((e) => (e.textContent ?? "").trim()),
      // An action is a button, or a link drawn as one (a border or a fill). A plain status link, like the home count, is not.
      actions: controls
        .filter((e) => {
          if (e === wordmark) return false;
          const cs = getComputedStyle(e);
          return e.tagName === "BUTTON" || Number.parseFloat(cs.borderTopWidth) > 0 || (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent");
        })
        .map((e) => (e.textContent ?? "").trim()),
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
    };
  });
}

for (const path of ROUTES) {
  for (const scale of [100, 125]) {
    for (const width of WIDTHS) {
      test(`header is one row, one line each, no overlap: ${path} at ${width}, text ${scale}%`, async ({ page }) => {
        await open(page, path, width, scale);
        const m = await measure(page);
        console.log(`${path} @${width}/${scale}%: ${JSON.stringify(m.visible)} sw ${m.sw} cw ${m.cw}`);
        expect(Math.max(...m.rows) - Math.min(...m.rows), `row centers ${m.rows.join(",")}`).toBeLessThanOrEqual(4);
        expect(m.multiLine).toEqual([]);
        expect(m.overlaps).toEqual([]);
        expect(m.sw).toBe(m.cw);
        // At most one action beside the wordmark below 768 px (the home count is a status link, not an action).
        expect(m.actions.length, m.actions.join(" | ")).toBeLessThanOrEqual(1);
      });
    }
  }
}

test.describe("the menu", () => {
  for (const path of MENU_PAGES) {
    test(`opens and closes by keyboard, and every header link is two taps away: ${path}`, async ({ page }) => {
      await open(page, path, 390, 125);
      const menu = page.getByRole("button", { name: "Menu" });
      await expect(menu).toHaveCount(1);
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect(page.locator("header nav a:visible")).toHaveCount(0);

      // Keyboard: Tab from the wordmark reaches the button, Enter opens, Tab walks the links, Escape closes.
      await page.locator("header a[href='/']").focus();
      await page.keyboard.press("Tab");
      await expect(menu).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(menu).toHaveAttribute("aria-expanded", "true");
      const links = page.locator("header nav a:visible");
      const count = await links.count();
      expect(count).toBeGreaterThanOrEqual(3);
      await page.keyboard.press("Tab");
      await expect(links.first()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveAttribute("aria-expanded", "false");
      await expect(menu).toBeFocused();
      await expect(page.locator("header nav a:visible")).toHaveCount(0);

      // Tapping: open, then every link shows and sits inside the viewport.
      await menu.click();
      for (const a of await links.all()) {
        const b = (await a.boundingBox())!;
        expect(b.x).toBeGreaterThanOrEqual(0);
        expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      }
      // A tap outside closes it.
      await page.mouse.click(10, 400);
      await expect(menu).toHaveAttribute("aria-expanded", "false");
    });
  }

  test("every old header link is still there: legal pages and docs", async ({ page }) => {
    const want: Record<string, string[]> = {
      "/terms": ["/vercel-errors", "/privacy", "/terms"],
      "/vercel-cron-job-not-running": ["/vercel-errors", "/privacy", "/terms"],
      "/docs": ["/docs", "/privacy", "/terms"],
    };
    for (const [path, hrefs] of Object.entries(want)) {
      await open(page, path, 390);
      await page.getByRole("button", { name: "Menu" }).click();
      const got = await page.$$eval("header nav a", (as) => as.map((a) => a.getAttribute("href")));
      expect(got).toEqual(hrefs);
      // Two taps: Menu, then the link.
      await page.locator("header nav a", { hasText: /^Terms$/ }).click();
      await expect(page).toHaveURL(/\/terms$/);
    }
  });
});

test("the homepage bar is the wordmark, the count and one sign-in button below 768", async ({ page }) => {
  for (const width of [390, 767]) {
    await open(page, "/", width);
    // The count chip renders only after the feed loads in the browser, after first paint; measuring before it shows a bar without it.
    await page.waitForSelector("header [data-loop-chip]", { state: "attached" });
    const m = await measure(page);
    expect(m.visible).toEqual(["spooky particles", expect.stringContaining("loops"), "Get started"]);
    expect(m.actions).toEqual(["Get started"]);
    await expect(page.getByRole("button", { name: "Menu" })).toHaveCount(0);
  }
});

test("no header adds a filled button", async ({ page }) => {
  for (const path of ROUTES) {
    for (const width of [390, 1440]) {
      await open(page, path, width);
      const filled = await page.evaluate(() => {
        const alpha = (c: string) => {
          if (c === "transparent") return 0;
          const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(c);
          if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
          const rgba = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\)/.exec(c);
          return rgba ? Number(rgba[1]) : 1;
        };
        return [...document.querySelectorAll<HTMLElement>("header a, header button")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && cs.display !== "none" && alpha(cs.backgroundColor) > 0.5;
          })
          .map((el) => (el.textContent ?? "").trim());
      });
      expect(filled, `${path} @${width}`).toEqual([]);
    }
  }
});

test("the footer's links are not repeated", async ({ page }) => {
  for (const path of ["/terms", "/docs", "/vercel-cron-job-not-running"]) {
    await open(page, path, 390);
    const hrefs = await page.$$eval("footer a[href]", (as) => as.map((a) => a.getAttribute("href")));
    expect(hrefs.length).toBeGreaterThan(3);
    expect(new Set(hrefs).size, `${path}: ${hrefs.join(" ")}`).toBe(hrefs.length);
    // The header's links are not stacked into the footer a second time: Privacy and Terms are there once each.
    expect(hrefs.filter((h) => h === "/privacy")).toHaveLength(1);
    expect(hrefs.filter((h) => h === "/terms")).toHaveLength(1);
  }
});

/**
 * The desktop header at 1440 is what it was on master: same links in the same order on one row, right-aligned.
 * Numbers were read from master before this change (header height 64, links 14 px, 20 px apart).
 */
test.describe("desktop header at 1440 is unchanged", () => {
  const EXPECT: Record<string, string[]> = {
    "/terms": ["spooky particles", "Vercel error guides", "Privacy", "Terms"],
    "/vercel-cron-job-not-running": ["spooky particles", "Vercel error guides", "Privacy", "Terms"],
    "/docs": ["spooky particles", "Docs", "Privacy", "Terms"],
    "/vercel-errors": ["spooky particles"],
    "/no-such-page-t7m": ["spooky particles"],
  };
  for (const [path, labels] of Object.entries(EXPECT)) {
    test(path, async ({ page }) => {
      await open(page, path, 1440, 100, 900);
      const m = await page.evaluate(() => {
        const header = document.querySelector("header")!;
        const h = header.getBoundingClientRect();
        const items = [...header.querySelectorAll<HTMLElement>("a, button")].map((e) => {
          const r = e.getBoundingClientRect();
          return { t: (e.textContent ?? "").trim(), x: r.left, w: r.width, cy: r.top + r.height / 2, display: getComputedStyle(e).display, shown: r.width > 0 };
        });
        return { h: h.height, items };
      });
      expect(m.items.filter((i) => i.shown).map((i) => i.t)).toEqual(labels);
      expect(m.h).toBe(64);
      expect(m.items.some((i) => i.t === "Menu" && i.shown)).toBe(false);
      const links = m.items.filter((i) => i.shown && i.t !== "spooky particles");
      // One row, 20 px between links, the last link ends at the content edge (max-w 1024 px column, 32 px padding).
      for (const l of links) expect(Math.abs(l.cy - m.h / 2)).toBeLessThanOrEqual(1);
      for (let i = 1; i < links.length; i++) expect(links[i].x - (links[i - 1].x + links[i - 1].w)).toBeCloseTo(20, 0);
      if (links.length) {
        const last = links[links.length - 1];
        expect(last.x + last.w).toBeCloseTo((1440 + 1024) / 2 - 32, 0);
      }
    });
  }
});
