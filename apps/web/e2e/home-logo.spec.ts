/**
 * T8: the logo (D46, direction B "full stop"). The favicon links, the old dashed-ring glyph gone, the full wordmark on
 * one line down to 288 px at 125% text, the green period's contrast on light, and the share image carrying the logo.
 * No outside calls: the public feed is mocked and every URL below is the app's own.
 * Named home-*.spec.ts so the homepage-only run (playwright.home.config.ts, no database) and the main e2e both pick it up.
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
const ROUTES = ["/", "/vercel-cron-job-not-running", "/docs", "/setup-md", "/terms", "/vercel-errors", "/no-such-page-t8"];

/** Same emulation as the T7m header e2e: 125% text is a 1/1.25 viewport plus a 125% root font. */
async function open(page: Page, path: string, width: number, scale = 100, height = 800) {
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: FEED }));
  await page.setViewportSize({ width: Math.round((width * 100) / scale), height });
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("header");
  if (scale !== 100) await page.evaluate((s) => void (document.documentElement.style.fontSize = `${s}%`), scale);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** Decode an image URL in the page and hand back pixels from the given spots (x, y). */
function pixels(page: Page, url: string, spots: [number, number][]) {
  return page.evaluate(
    async ([u, pts]) => {
      const img = new Image();
      img.src = u as string;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      return { w: img.naturalWidth, h: img.naturalHeight, px: (pts as [number, number][]).map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data]) };
    },
    [url, spots] as const,
  );
}

test("the head links the new favicon: icon.svg, favicon.ico and the 180 px apple icon, each with a version in its URL", async ({ page, request }) => {
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: FEED }));
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const links = await page.$$eval("head link[rel~='icon'], head link[rel='apple-touch-icon']", (ls) =>
    ls.map((l) => ({ rel: l.getAttribute("rel"), href: l.getAttribute("href")!, type: l.getAttribute("type"), sizes: l.getAttribute("sizes") })),
  );
  const svg = links.find((l) => l.href.startsWith("/icon.svg"));
  const ico = links.find((l) => l.href.startsWith("/favicon.ico"));
  const apple = links.find((l) => l.rel === "apple-touch-icon");
  expect(svg, JSON.stringify(links)).toBeTruthy();
  expect(ico, JSON.stringify(links)).toBeTruthy();
  expect(apple?.href).toMatch(/^\/apple-icon/);
  expect(apple?.sizes).toBe("180x180");
  // A changed file gets a new URL, so a browser that cached the old tab icon fetches the new one.
  for (const l of [svg!, ico!, apple!]) expect(l.href, "versioned URL").toMatch(/\?[\w.-]+$/);

  const svgBody = await (await request.get(svg!.href)).text();
  expect(svgBody).toContain("<path");
  expect(svgBody).not.toMatch(/dasharray|stroke/i);
  expect((await request.get(ico!.href)).headers()["content-type"]).toMatch(/icon/);
  const appleRes = await request.get(apple!.href);
  expect(appleRes.status()).toBe(200);
  expect(appleRes.headers()["content-type"]).toBe("image/png");
});

test("the apple icon is 180 px with a solid dark background and the s. in the middle (no transparent corners)", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const href = await page.$eval("head link[rel='apple-touch-icon']", (l) => l.getAttribute("href")!);
  const { w, h, px } = await pixels(page, href, [[0, 0], [179, 0], [0, 179], [179, 179], [7, 90]]);
  expect([w, h]).toEqual([180, 180]);
  for (const p of px) {
    expect(p[3], `alpha ${p}`).toBe(255);
    expect(Math.max(p[0], p[1], p[2]), `dark ${p}`).toBeLessThan(40);
  }
});

test("the old dashed-ring glyph is gone from every header", async ({ page }) => {
  for (const path of ROUTES) {
    await open(page, path, 390);
    const old = await page.evaluate(() => ({
      // The wordmark link holds text and a CSS dot, no drawing. (The home chip's pair glyph is a different thing and stays.)
      svgs: document.querySelectorAll("header a[href='/'] svg, header a[href='/app'] svg").length,
      dashed: document.querySelectorAll("[stroke-dasharray='1.8 2.6'], [stroke-dasharray='1.6 2.4'], [stroke-dasharray='1.4 2.2']").length,
    }));
    expect(old, path).toEqual({ svgs: 0, dashed: 0 });
  }
});

for (const path of ROUTES) {
  for (const width of [288, 320, 360, 390]) {
    test(`the full "spooky particles." shows on one line: ${path} at ${width}, text 125%`, async ({ page }) => {
      await open(page, path, width, 125);
      const m = await page.evaluate(() => {
        const a = document.querySelector<HTMLElement>("header a[href='/'], header a[href='/app']")!;
        const range = document.createRange();
        range.selectNodeContents(a.firstChild!); // the words (the text node); the dot is its own inline box
        const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
        const dot = a.querySelector("span")!.getBoundingClientRect();
        const box = a.getBoundingClientRect();
        const hidden = [...a.querySelectorAll("*")].concat(a).some((e) => {
          const cs = getComputedStyle(e);
          return cs.display === "none" || cs.visibility === "hidden" || e.classList.contains("sr-only");
        });
        return {
          text: (a.textContent ?? "").trim(),
          // One line box: the text's own rects share one top and one bottom.
          lines: new Set(rects.map((r) => Math.round(r.top))).size,
          boxH: box.height,
          fontSize: Number.parseFloat(getComputedStyle(a).fontSize),
          right: box.right,
          dotRight: dot.right,
          dotW: dot.width,
          vw: window.innerWidth,
          scrollW: document.documentElement.scrollWidth,
          hidden,
        };
      });
      expect(m.text).toBe("spooky particles");
      expect(m.hidden).toBe(false);
      expect(m.lines).toBe(1);
      expect(m.boxH).toBeLessThan(m.fontSize * 1.6);
      expect(m.dotW).toBeGreaterThan(1);
      expect(m.dotRight).toBeLessThanOrEqual(m.right + 0.5);
      expect(m.right).toBeLessThanOrEqual(m.vw);
      expect(m.scrollW).toBeLessThanOrEqual(m.vw);
    });
  }
}

test("at 288 px and 125% text nothing in the header overlaps the words of the wordmark, the Menu button least of all", async ({ page }) => {
  for (const path of ["/", "/vercel-cron-job-not-running", "/docs"]) {
    await open(page, path, 288, 125);
    const m = await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>("header a[href='/'], header a[href='/app']")!;
      // The words' own client rects (the text node), so a nowrap box that spills past its parent still counts.
      const range = document.createRange();
      range.selectNodeContents(a.firstChild!);
      const words = [...range.getClientRects()].filter((r) => r.width > 0);
      const dot = a.querySelector("span")!.getBoundingClientRect();
      const boxes = [...words, dot];
      const hits: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>("header a, header button, header nav")) {
        if (el === a || a.contains(el)) continue;
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        if (r.width === 0 || r.height === 0 || cs.display === "none" || cs.visibility === "hidden") continue;
        if (boxes.some((b) => r.left < b.right - 0.5 && r.right > b.left + 0.5 && r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5)) hits.push((el.textContent ?? "").trim() || el.tagName);
      }
      return { hits, menu: [...document.querySelectorAll("header button")].map((b) => (b.textContent ?? "").trim()), wordsRight: Math.max(...boxes.map((b) => b.right)) };
    });
    expect(m.hits, path).toEqual([]);
    expect(m.wordsRight, path).toBeLessThanOrEqual(230);
  }
});

test("the period is a signal-green circle and holds 3:1 against the page on light as well as dark", async ({ page }) => {
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await open(page, "/", 390);
    const c = await page.evaluate(() => {
      const dot = document.querySelector("header a[href='/'] span")!;
      const to = (v: string) => {
        // Computed colors can come back as oklch(), so draw one pixel and read it back as sRGB.
        const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
        ctx.fillStyle = v;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      return { dot: to(getComputedStyle(dot).backgroundColor), page: to(getComputedStyle(document.body).backgroundColor), radius: getComputedStyle(dot).borderRadius };
    });
    const lum = ([r, g, b]: number[]) => {
      const f = (x: number) => (x / 255 <= 0.04045 ? x / 255 / 12.92 : ((x / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const [hi, lo] = [Math.max(lum(c.dot), lum(c.page)), Math.min(lum(c.dot), lum(c.page))];
    expect((hi + 0.05) / (lo + 0.05), `${scheme} ${JSON.stringify(c)}`).toBeGreaterThanOrEqual(3);
    expect(c.dot[1], "green channel leads").toBeGreaterThan(c.dot[0]);
    expect(c.dot[1]).toBeGreaterThan(c.dot[2]);
  }
});

test("the share image returns 200 as a 1200 by 630 PNG with the logo drawn at the top", async ({ page, request }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const og = await page.$eval("meta[property='og:image']", (m) => m.getAttribute("content")!);
  expect(og).toMatch(/\/opengraph-image/);
  const tw = await page.$$eval("meta[name='twitter:card'], meta[name='twitter:image']", (ms) => ms.map((m) => `${m.getAttribute("name")}=${m.getAttribute("content")}`));
  expect(tw.join(" ")).toContain("summary_large_image");
  const path = new URL(og).pathname + new URL(og).search;
  const res = await request.get(path);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("image/png");
  // The lockup is centered 40 px down at 36 px tall: ink pixels (bright) and the green period must be in that band.
  const band = await page.evaluate(async (u) => {
    const img = new Image();
    img.src = u;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 40, c.width, 36).data;
    let ink = 0;
    let green = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 200 && d[i + 1] > 200 && d[i + 2] > 190) ink++;
      if (d[i + 1] > 150 && d[i] < 140 && d[i + 2] < 160 && d[i + 1] - d[i] > 40) green++;
    }
    return { w: img.naturalWidth, h: img.naturalHeight, ink, green };
  }, path);
  expect([band.w, band.h]).toEqual([1200, 630]);
  expect(band.ink, "logo letters").toBeGreaterThan(400);
  expect(band.green, "green period").toBeGreaterThan(8);
});

test("every public page names the same share image in its meta", async ({ page, request }) => {
  for (const path of ["/", "/docs", "/vercel-cron-job-not-running", "/terms"]) {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const og = await page.locator("meta[property='og:image']").first().getAttribute("content");
    expect(og, path).toBeTruthy();
    const u = new URL(og!);
    expect(u.pathname).toMatch(/opengraph-image/);
    expect((await request.get(u.pathname + u.search)).status(), path).toBe(200);
  }
});
