/**
 * Homepage, brief T1: the closed loop leads, the page stays under 500 words, and the copy prompt is one row on phones.
 * Run against `next build + next start`. Most checks mock the public fixes feed; the ssr-html check reads the real database, where it seeds one closed-loop fix.
 */
import { expect, test, type Page } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;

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

test.describe("ssr-html", () => {
  // One opted-in account (created after the feed default date) with one closed-loop fix, written the way the app stores it.
  test.beforeAll(async () => {
    const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });
    try {
      const id = "e2e-home-closed-loop-user";
      await pool.query(`insert into "user" (id, name, email, email_verified) values ($1, 'E2E fix feed', 'e2e-home-feed@example.com', true) on conflict do nothing`, [id]);
      const fix = { at: "2026-12-09T10:00:00.000Z", what: "Deploy failed", minutes: 10, agent: true, checked: true };
      await pool.query(`insert into events (id, user_id, name, properties) values ('00000000-0000-4000-8000-0000000000e2', $1, 'public_feed.fix', $2) on conflict (id) do nothing`, [id, JSON.stringify({ key: `${fix.at}|${fix.what}|${fix.minutes}`, ...fix })]);
      // Six more closed loops older than the first unfiltered page: stored with no steps (as rows stored before the steps existed),
      // then the steps added as flags rows. 55 newer fixes with no steps push the six past page 1 (limit 50).
      const row = (kind: string, n: number, at: string, extra: object) => {
        const f = { at, what: "Scheduled job went quiet", minutes: 10 + n };
        return pool.query(`insert into events (id, user_id, name, properties) values ($1, $2, $3, $4) on conflict (id) do nothing`, [`00000000-0000-4000-8000-${kind}${String(n).padStart(8, "0")}`, id, kind === "0e2a" ? "public_feed.fix_flags" : "public_feed.fix", JSON.stringify({ key: `${at}|${f.what}|${f.minutes}`, ...f, ...extra })]);
      };
      for (let n = 1; n <= 6; n++) {
        const at = `2026-12-0${n}T10:00:00.000Z`;
        await row("0e2b", n, at, {});
        await row("0e2a", n, at, { agent: true, checked: true });
      }
      for (let n = 1; n <= 55; n++) await row("0e2c", n, `2026-12-08T${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}:00.000Z`, {});
    } finally {
      await pool.end();
    }
  });

  test("the raw server HTML holds the count of the seeded closed loop", async ({ request }) => {
    test.setTimeout(150_000);
    // The server read is cached for about a minute and the build may have cached an empty one: wait for the next refresh.
    await expect
      .poll(async () => (await request.get("/")).text(), { timeout: 120_000, intervals: [3_000] })
      .toContain(">7</span> loops closed since");
    const res = await request.get("/");
    expect(res.status()).toBe(200);
  });
});

test.describe("strip-from-the-real-server", () => {
  test("the unmocked strip shows min(5, loopClosed) rows, older ones with steps added later", async ({ page, request }) => {
    test.setTimeout(180_000);
    // The API read is cached for about a minute: wait until it holds the seeded loops. `request` is not intercepted by page routes.
    await expect
      .poll(async () => ((await (await request.get("/api/v1/public/fixes?loop=closed&limit=5")).json()) as { loopClosed: number }).loopClosed, { timeout: 150_000, intervals: [3_000] })
      .toBe(7);
    const { loopClosed } = (await (await request.get("/api/v1/public/fixes?loop=closed&limit=5")).json()) as { loopClosed: number };
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator('ol[aria-label="Newest closed loops"] > li:visible')).toHaveCount(Math.min(5, loopClosed), { timeout: 30_000 });
    // Every older fix with its steps added later shows its steps in the full list.
    await page.getByRole("button", { name: "List every fix" }).click();
    await expect(page.locator("#live-fixes ol#fix-list .fix-agent")).toHaveCount(2, { timeout: 30_000 });
  });
});

test("the strip shows five closed-loop rows and hides the rest behind List every fix", async ({ page }) => {
  await open(page, 1440, 900);
  const visible = page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row");
  await expect(visible).toHaveCount(5);
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-agent")).toHaveCount(5);
  // The server's own count (the seeded database) shows first; wait for the mocked feed's 8.
  await expect(page.locator("header a[href='#live-fixes']")).toContainText("8");
  await expect(page.locator("#fixes-h")).toContainText("8");
  await page.getByRole("button", { name: "List every fix" }).click();
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row")).toHaveCount(FIXES.length);
});

test.describe("strip-legend", () => {
  // 312 is 390 at 125% text, emulated like header.spec.ts: a narrower viewport and a larger root font.
  for (const [w, scale] of [
    [1440, 100],
    [390, 100],
    [312, 125],
  ]) {
    test(`the legend reads caught, agent got it, checked live and wraps with no sideways scroll at ${w}, text ${scale}%`, async ({ page }) => {
      await open(page, w, 844);
      if (scale !== 100) await page.evaluate((x) => void (document.documentElement.style.fontSize = `${x}%`), scale);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const legend = page.locator("#live-fixes .fix-legend");
      await expect(legend.locator("> span")).toHaveText(["caught", "agent got it", "checked live"]);
      const m = await legend.evaluate((el) => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        right: el.getBoundingClientRect().right,
        spans: [...el.children].map((c) => {
          const r = c.getBoundingClientRect();
          return { right: r.right, h: r.height, lh: Number.parseFloat(getComputedStyle(c).lineHeight) };
        }),
      }));
      expect(m.sw).toBe(m.cw);
      for (const sp of m.spans) {
        expect(sp.right).toBeLessThanOrEqual(m.cw);
        expect(sp.h, "one entry stays on one line").toBeLessThanOrEqual(sp.lh * 1.5);
      }
    });
  }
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

async function filledButtons(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const alpha = (c: string) => {
      if (c === "transparent") return 0;
      const slash = /\/\s*([\d.]+)(%?)\s*\)/.exec(c);
      if (slash) return Number(slash[1]) / (slash[2] ? 100 : 1);
      const rgba = /^rgba\((?:[^,]+,){3}\s*([\d.]+)\)/.exec(c);
      return rgba ? Number(rgba[1]) : 1;
    };
    return [...document.querySelectorAll<HTMLElement>("a, button")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const visible = r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none";
        const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
        return visible && inView && alpha(cs.backgroundColor) > 0.5;
      })
      .map((el) => (el.textContent ?? "").trim().slice(0, 40));
  });
}

test.describe("t1c-one-primary-and-chip-words", () => {
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`one filled button in the first viewport, and the chip words, at ${w}`, async ({ page }) => {
      await open(page, w, h);
      const chip = page.locator("[data-loop-chip]");
      await expect(chip).toContainText("8");
      const filled = await filledButtons(page);
      expect(filled, `filled buttons: ${filled.join(" | ")}`).toHaveLength(1);
      expect(filled[0]).toMatch(/^Continue with GitHub/);

      const n = await page.locator("#fixes-h .tabular-nums").innerText();
      expect((await chip.innerText()).replace(/\s+/g, " ").trim()).toBe(w >= 401 ? `${n} loops closed` : `${n} closed`);
    });
  }

  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ]) {
    test(`returning visitor (last provider set): one filled button at ${w}`, async ({ page }) => {
      await page.addInitScript(() => window.localStorage.setItem("sp:last-sign-in", "github"));
      await open(page, w, h);
      await expect(page.locator("header").getByRole("button", { name: "Continue with GitHub" })).toBeVisible();
      const filled = await filledButtons(page);
      expect(filled, `filled buttons: ${filled.join(" | ")}`).toHaveLength(1);
      expect(filled[0]).toMatch(/^Continue with GitHub/);
      expect(await page.locator("header").getByRole("button", { name: "Continue with GitHub" }).evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(32);
    });
  }
});
