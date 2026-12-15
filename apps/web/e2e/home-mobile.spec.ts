/**
 * Homepage first screen on phones (taste brief T2). Run against `next build && next start`, no database needed:
 * the public fixes feed is mocked so the header count renders at every width. Config: playwright.home.config.ts.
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

async function open(page: Page, width: number, height: number, loopClosed = FEED.loopClosed) {
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: { ...FEED, loopClosed } }));
  await page.setViewportSize({ width, height });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("header a[href='#live-fixes']", { state: "attached" });
  // The server HTML already has a count; wait for the client refresh to bring the mocked one.
  await expect(page.locator("header a[href='#live-fixes']")).toHaveText(`${loopClosed} fixed`);
}

const redFill = (page: Page) => page.evaluate(() => Number.parseFloat(getComputedStyle(document.querySelector(".trace")!).getPropertyValue("--p-red")));
const count = (page: Page) => page.locator(".trace-count").first().innerText();

for (const width of [320, 360, 375, 390]) {
  test(`header is one row and the page does not scroll sideways at ${width}`, async ({ page }) => {
    await open(page, width, 844);
    const m = await page.evaluate(() => {
      const mark = document.querySelector("header a[href='/']")!.getBoundingClientRect();
      const nav = [...document.querySelectorAll("header a, header button")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
      const hdr = document.querySelector("header")!.getBoundingClientRect();
      const parts = [...document.querySelectorAll("header a, header button")].map((e) => `${(e.textContent ?? "").trim().slice(0, 14)}:${Math.round(e.getBoundingClientRect().left)}-${Math.round(e.getBoundingClientRect().right)}`);
      return { parts, markH: mark.height, tops: nav.map((r) => r.top + r.height / 2), hdrH: hdr.height, right: Math.max(...nav.map((r) => r.right)), sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth };
    });
    console.log(`@${width}: header parts ${JSON.stringify(m.parts)}`);
    console.log(`@${width}: scrollWidth ${m.sw} clientWidth ${m.cw} header ${m.hdrH}px`);
    expect(m.sw).toBe(m.cw);
    expect(m.markH).toBeLessThanOrEqual(30);
    expect(Math.max(...m.tops) - Math.min(...m.tops)).toBeLessThan(12);
    expect(m.right).toBeLessThanOrEqual(width);
  });
}

test("360: a five-digit count shows in full and the header still fits", async ({ page }) => {
  await open(page, 360, 844, 12345);
  const m = await page.evaluate(() => {
    const a = document.querySelector<HTMLElement>("header a[href='#live-fixes']")!;
    const wrap = a.parentElement!;
    const right = Math.max(...[...document.querySelectorAll("header a, header button")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => r.right));
    return { text: a.textContent ?? "", shown: a.getBoundingClientRect().width > 0, sw: wrap.scrollWidth, cw: wrap.clientWidth, aw: a.scrollWidth, acw: a.clientWidth, right };
  });
  console.log(`360 count 12345: wrapper ${m.sw}/${m.cw}, link ${m.aw}/${m.acw}, right ${Math.round(m.right)}`);
  expect(m.shown).toBe(true);
  expect(m.text).toBe("12345 fixed");
  expect(m.sw).toBeLessThanOrEqual(m.cw);
  expect(m.aw).toBeLessThanOrEqual(m.acw);
  expect(m.right).toBeLessThanOrEqual(360);
});

test("390x844: the primary sign-in button is inside the first viewport, and there is one", async ({ page }) => {
  await open(page, 390, 844);
  const b = page.locator("#sign-in").getByRole("button", { name: /^Continue with GitHub/ });
  await expect(b).toHaveCount(1);
  const box = (await b.boundingBox())!;
  console.log(`button bottom y ${Math.round(box.y + box.height)}`);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(844);
  expect(await page.locator("#sign-in").count()).toBe(1);
  expect(await page.locator("#closing-sign-in").count()).toBe(1);
});

test("DOM order and links are the desktop's: trace before the way in, nav goes to #sign-in", async ({ page }) => {
  await open(page, 390, 844);
  const order = await page.evaluate(() => {
    const t = document.querySelector(".hero .trace")!;
    const s = document.querySelector("#sign-in")!;
    return Boolean(t.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);
  await expect(page.locator("header a[href='#sign-in']")).toHaveCount(1);
  // Same hrefs as before this change: the bar's three links, the Vercel install link (when enabled) and the footer.
  const links = await page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")));
  expect(links.slice(0, 3)).toEqual(["/", "#live-fixes", "#sign-in"]);
  expect(links.filter((h) => h?.startsWith("/api/")).every((h) => h === "/api/connect/vercel/start?ref=h7")).toBe(true);
  expect(links).toContain("/setup.md");
});

test("390: the trace is drawn at first paint, with no wait", async ({ page }) => {
  await open(page, 390, 844);
  expect(await redFill(page)).toBe(1);
  const m = await page.evaluate(() => {
    const red = document.querySelector(".trace-v-red")!;
    const r = red.getBoundingClientRect();
    const dyn = [...document.querySelectorAll(".trace-tall .trace-dyn")].map((e) => Number(getComputedStyle(e).opacity));
    return { h: r.height, op: Number(getComputedStyle(red).opacity), dyn };
  });
  console.log(`390 t=0: red stroke ${Math.round(m.h)}px tall, opacity ${m.op}, notes ${m.dyn.join(",")}`);
  expect(m.h).toBeGreaterThan(20);
  expect(m.op).toBe(1);
  for (const o of m.dyn) expect(o).toBe(1);
  expect(await count(page)).toContain("9");
});

test("1440: the desktop sweep still runs, then settles", async ({ page }) => {
  await open(page, 1440, 900);
  await expect.poll(() => redFill(page), { timeout: 4000 }).toBeLessThan(1);
  await expect.poll(() => redFill(page), { timeout: 8000 }).toBe(1);
});

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  for (const [w, h] of [
    [390, 844],
    [1440, 900],
  ]) {
    test(`the trace draws at once at ${w}`, async ({ page }) => {
      await open(page, w, h);
      expect(await redFill(page)).toBe(1);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      expect(await redFill(page)).toBe(1);
      expect(await count(page)).toMatch(/^9[\s\S]*48/);
    });
  }
});
