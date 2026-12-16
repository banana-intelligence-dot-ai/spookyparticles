/**
 * Homepage, brief T1: the closed loop leads, the page stays under 250 words on phones, and the copy prompt is one row on phones.
 * Run against `next build + next start`. Most checks mock the public fixes feed; the ssr-html check reads the real database, where the harness seeds the closed-loop fixes (seed-closed-loop.ts).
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
    test(`the headline and visible word budget at ${w}`, async ({ page }) => {
      await open(page, w, h);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Nothing you ship\s+breaks quietly\./);
      await expect(page.locator("#fixes-h")).toHaveText("8 fixes since Nov 10.");
      await expect(page.locator("ol.watch > li")).toHaveCount(6);
      const words = await page.evaluate(() => {
        const hidden = document.createElement("style");
        hidden.textContent = ".sr-only { display: none !important }";
        document.head.append(hidden);
        const text = ["main", "footer"].map((tag) => document.querySelector<HTMLElement>(tag)!.innerText).join(" ");
        hidden.remove();
        return text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
      });
      console.log(`@${w}: homepage innerText words ${words}`);
      expect(words).toBeGreaterThanOrEqual(150);
      expect(words).toBeLessThan(w === 390 ? 250 : 500);
    });
  }

  test("watch spacing, proof lines, and the compact footer", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, 1440, 900);
    const rows = page.locator("ol.watch > li");
    await expect(rows).toHaveCount(6);
    for (const row of await rows.all()) {
      await expect(row).toHaveCSS("grid-template-columns", "320px 640px");
      await expect(row).toHaveCSS("padding-top", "48px");
    }
    await expect(rows.locator("figcaption")).toHaveCount(4);
    for (const caption of await rows.locator("figcaption").all()) {
      await expect(caption).toHaveCSS("font-size", "12px");
      await expect(caption).toHaveCSS("font-family", /mono/i);
    }
    await expect(page.locator("#live-fixes")).toHaveCSS("padding-top", "96px");
    await expect(page.locator(".watch-card")).toHaveCount(0);
    const labels = rows.first().locator("figure > div.watch-wide span");
    await expect(labels).toHaveText(["quiet jobs", "other fixes"]);
    for (const label of await labels.all()) {
      await expect(label).toHaveCSS("font-family", /mono/i);
    }
    const quiet = rows.first().locator("figcaption");
    // The feed has 10 fixes, all quiet jobs; the newest closed one landed Dec 9, 28 minutes.
    const jobsCaption = "10 of 10 were quiet jobs, latest fixed in 28m";
    await expect(quiet).toHaveText(jobsCaption, { useInnerText: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(quiet).toHaveText(jobsCaption, { useInnerText: true });
    expect((await quiet.boundingBox())!.height).toBeLessThanOrEqual(54); // at most three lines at 390
    for (const row of await rows.all()) {
      await expect(row).toHaveCSS("padding-top", "24px");
    }
    await expect(rows.first()).toHaveCSS("padding-bottom", "24px");
    await expect(page.locator("#live-fixes")).toHaveCSS("padding-top", "48px");
    await expect(page.getByRole("group", { name: "Fix feed summary" })).toHaveAccessibleDescription(/Latest fix: .*The feed is anonymous/);
    await expect(page.locator("#live-fixes + #get-started")).toHaveCSS("padding-top", "24px");
    await expect(page.locator("footer .trace-rule")).toHaveCount(0);
    const links = page.locator("footer a:visible");
    await expect(links).toHaveText(["GitHub", "Privacy", "Terms", "Security", "For agents", "Error guides", "Contact"]);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    expect(await links.evaluateAll((as) => new Set(as.map((a) => a.getBoundingClientRect().top)).size)).toBe(2);
    await expect(page.locator(".home-links")).toHaveCSS("flex-wrap", "wrap");
    const hero = page.locator("#sign-in").getByRole("button", { name: /^Continue with GitHub/ });
    const ink = await hero.evaluate((el) => getComputedStyle(el).backgroundColor);
    await expect(page.locator("#closing-sign-in")).toHaveCSS("background-color", ink);
    await expect(page.locator("#closing-sign-in")).toHaveAttribute("href", "#sign-in");
  });

  test("the footer has one Vercel error guides link and no list of error links", async ({ page }) => {
    await open(page, 1440, 900);
    await expect(page.locator("footer a[href='/vercel-errors']")).toHaveText("Error guides");
    expect(await page.locator("footer a[href^='/vercel-']").count()).toBe(1);
  });

  test("the desktop footer keeps seven links and the legal copy", async ({ page }) => {
    await open(page, 1440, 900);
    await expect(page.locator("footer a")).toHaveText(["GitHub", "Privacy", "Terms", "Security", "For agents", "Error guides", "Contact"]);
    await expect(page.locator("footer a[href='mailto:hello@spookyparticles.com']")).toHaveText("Contact");
    await expect(page.locator("footer p span")).toHaveText(["© 2026 Banana Intelligence, LLC", "Not affiliated with Vercel."]);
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
  // The fix feed is seeded by the harness (e2e/seed-closed-loop.ts) before the build, so the first read already holds it.
  test("the raw server HTML holds the count of the seeded closed loop", async ({ request }) => {
    test.setTimeout(150_000);
    await expect
      .poll(async () => (await request.get("/")).text(), { timeout: 120_000, intervals: [3_000] })
      .toContain(">7</span> fixes since");
    const res = await request.get("/");
    expect(res.status()).toBe(200);
  });
});

test.describe("strip-from-the-real-server", () => {
  test("the unmocked strip represents min(3, loopClosed) fixes and dedupes older same-kind rows", async ({ page, request }) => {
    test.setTimeout(180_000);
    // The API read is cached for about a minute: wait until it holds the seeded loops. `request` is not intercepted by page routes.
    await expect
      .poll(async () => ((await (await request.get("/api/v1/public/fixes?loop=closed&limit=3")).json()) as { loopClosed: number }).loopClosed, { timeout: 150_000, intervals: [3_000] })
      .toBe(7);
    const { loopClosed } = (await (await request.get("/api/v1/public/fixes?loop=closed&limit=3")).json()) as { loopClosed: number };
    await page.goto("/", { waitUntil: "domcontentloaded" });
    const newest = page.locator('ol[aria-label="Newest closed loops"] > li:visible');
    await expect.poll(
      () => newest.evaluateAll((rows) => rows.reduce((total, row) => total + Number((row as HTMLElement).dataset.fixCount), 0)),
      { timeout: 30_000 },
    ).toBe(Math.min(3, loopClosed));
    await page.getByRole("button", { name: "List every fix" }).click();
    const older = page.locator("#live-fixes ol#fix-list .fix-row");
    await expect.poll(
      () => older.evaluateAll((rows) => Math.max(...rows.map((row) => Number((row as HTMLElement).dataset.fixCount)))),
      { timeout: 30_000 },
    ).toBeGreaterThan(1);
  });
});

test("the strip dedupes consecutive fix kinds and hides the rest behind List every fix", async ({ page }) => {
  await open(page, 1440, 900);
  const visible = page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row");
  await expect(visible).toHaveCount(1);
  await expect(visible).toHaveAttribute("data-fix-count", "3");
  await expect(visible).toContainText("×3");
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-pair[data-checked]")).toHaveCount(1);
  // The server's own count (the seeded database) shows first; wait for the mocked feed's 8.
  await expect(page.locator("header a[href='#live-fixes']")).toHaveText("8 fixes");
  await expect(page.locator("#fixes-h")).toContainText("8");
  await page.getByRole("button", { name: "List every fix" }).click();
  const expanded = page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row");
  await expect(expanded).toHaveCount(2);
  expect(await expanded.evaluateAll((rows) => rows.reduce((total, row) => total + Number((row as HTMLElement).dataset.fixCount), 0))).toBe(FIXES.length);
});

test("the shortest feed bar starts at 24 px", async ({ page }) => {
  await open(page, 1440, 900);
  // The server renders its own rows first (the seeded database), then the client refresh swaps in the mocked feed.
  // Wait for the mocked feed's merged row, then read everything in one evaluate by selector: no element handle
  // survives a re-render (a detached node reports empty computed styles).
  await expect(page.locator("#live-fixes ol.fix-list:not([hidden]) .fix-row[data-fix-count=\"3\"]")).toBeVisible();
  await page.addStyleTag({ content: "#live-fixes .fix-pair { --len: 0 !important; }" });
  const size = await page.evaluate(() => {
    const element = document.querySelector("#live-fixes ol.fix-list:not([hidden]) .fix-pair");
    if (!element) return null;
    return { line: getComputedStyle(element, "::before").width, dot: getComputedStyle(element, "::after").left };
  });
  expect(size).toEqual({ line: "24px", dot: "24px" });
});

test("the watch rows reveal once and remain visible with reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await open(page, 390, 844);
  const row = page.locator("ol.watch > li").last();
  await expect(row).toHaveAttribute("data-reveal", "pending");
  // Content is never hidden: before any scroll every revealed element, and the hero trace, is fully opaque and at most 4px low.
  const first = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-reveal], .trace, .trace-red, .trace-green, .trace-dyn")].map((el) => {
    const s = getComputedStyle(el);
    const ty = s.transform === "none" ? 0 : new DOMMatrixReadOnly(s.transform).m42;
    return { opacity: s.opacity, ty, what: `${el.tagName}.${el.className}`.slice(0, 40) };
  }));
  for (const el of first) {
    // The trace's marks keep their designed 0.85 tint; nothing may be hidden.
    if (/trace-(red|green|dyn)/.test(el.what)) expect(Number(el.opacity), el.what).toBeGreaterThanOrEqual(0.85);
    else expect(el.opacity, el.what).toBe("1");
    expect(el.ty, el.what).toBeLessThanOrEqual(4);
  }
  await row.scrollIntoViewIfNeeded();
  await expect(row).toHaveAttribute("data-reveal", "in");
  await expect(row).toHaveCSS("opacity", "1");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(row).toHaveAttribute("data-reveal", "in");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator('[data-reveal="pending"]')).toHaveCount(0);
  await expect(row).toHaveCSS("transform", "none");
  await expect(row).toHaveCSS("transition-duration", "0s");
});

test.describe("strip-legend", () => {
  // 312 is 390 at 125% text, emulated like header.spec.ts: a narrower viewport and a larger root font.
  for (const [w, scale] of [
    [1440, 100],
    [390, 100],
    [320, 100],
    [320, 200],
  ]) {
    test(`the legend shows its words, keeps a spoken label, and wraps with no sideways scroll at ${w}, text ${scale}%`, async ({ page }) => {
      await open(page, w, 844);
      if (scale !== 100) await page.evaluate((x) => void (document.documentElement.style.fontSize = `${x}%`), scale);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const legend = page.locator("#live-fixes .fix-legend");
      await expect(legend).toHaveAttribute("aria-label", /caught.*checked live/);
      await expect(legend.locator("> span")).toHaveText(["caught", "checked live"]);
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
      // "agent got it" shows only while the full list is open.
      await page.locator("#live-fixes .fix-more").click();
      await expect(legend.locator("> span")).toHaveText(["caught", "agent got it", "checked live"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});

test.describe("copy-prompt-390-and-desktop", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });

  test("390x844: the prompt is one row, 9m 48s is on the first screen, and copy puts the full prompt on the clipboard", async ({ page }) => {
    await open(page, 390, 844);
    await expect(page.locator(".paste-pill")).toHaveCount(1);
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

    // The pill is disabled until React has mounted (data-ready), so a click can't land before its handler exists.
    // The clipboard is shared by the whole browser: start from an empty one.
    await expect(pill).toHaveAttribute("data-ready", "true");
    await page.evaluate(() => navigator.clipboard.writeText(""));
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
      await expect(chip).toHaveText("8 fixes");
      const filled = await filledButtons(page);
      expect(filled, `filled buttons: ${filled.join(" | ")}`).toHaveLength(1);
      expect(filled[0]).toMatch(/^Continue with GitHub/);

      const n = await page.locator("#fixes-h .tabular-nums").innerText();
      const link = page.locator("header a[href='#live-fixes']");
      await expect(link).toHaveText(`${n} fixes`);
      await expect(link).toHaveAccessibleName(new RegExp(`^${n} fixes since Nov 10`));
      await expect(link.locator(".pair-glyph")).toBeVisible();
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
