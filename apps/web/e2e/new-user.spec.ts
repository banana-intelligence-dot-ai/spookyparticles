/**
 * #109: a brand-new person signs in with GitHub (then Google, then Vercel) through Better Auth's real callback,
 * lands on /app, sees the setup card, and has a users row with no connections. Signing in again as
 * the same person reuses that account. The provider is the fake OAuth server in e2e/harness.ts.
 */
import { existsSync, mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;
const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });
test.afterAll(() => pool.end());

type Provider = "github" | "google" | "vercel";
const run = Date.now().toString().slice(-9);
const person = (provider: Provider, tag = "") => ({
  provider,
  id: provider === "github" ? `7${tag === "" ? "" : tag === "arrival" ? 8 : 9}${run}` : provider === "vercel" ? `vc${run}` : `10${run}`,
  login: `fresh-${provider}${tag}-${run}`,
  name: `Fresh ${provider}${tag} ${run}`,
  email: `fresh-${provider}${tag}-${run}@e2e.spookyparticles.test`,
});

async function queue(who: ReturnType<typeof person>) {
  const r = await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(who) });
  expect(r.ok).toBe(true);
}

async function rows(email: string) {
  const users = await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email]);
  const ids = users.rows.map((u) => u.id);
  const accounts = ids.length ? await pool.query(`select provider_id from account where user_id = any($1)`, [ids]) : { rows: [] };
  const connections = ids.length ? await pool.query(`select id from connections where user_id = any($1)`, [ids]) : { rows: [] };
  return { users: ids, accounts: accounts.rows.length, connections: connections.rows.length };
}

/** What a catch would leave behind. The Example row is a drawing: a new account keeps all of these at zero. */
async function catches(email: string) {
  const users = await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email]);
  const ids = users.rows.map((u) => u.id);
  const n = async (table: string) => (ids.length ? Number((await pool.query(`select count(*) as n from ${table} where user_id = any($1)`, [ids])).rows[0].n) : 0);
  return { incidents: await n("breaks"), findings: await n("findings"), jobs: await n("checkin_jobs"), checks: await n("project_checks"), alerts: await n("alerts") };
}

// Better Auth's sign-in limit (3 per 10 s window per address) stays on; every request here is from
// 127.0.0.1, so each sign-in start waits out the window instead of loosening the limit for tests.
let lastStart = 0;
async function signIn(page: Page, provider: Provider) {
  await page.goto("/");
  const wait = lastStart + 10_500 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastStart = Date.now();
  // D41: the homepage leads with GitHub; Google and Vercel sit behind "Other ways to sign in".
  if (provider !== "github") await page.getByRole("button", { name: "Other ways to sign in" }).first().click();
  const label = { github: "Continue with GitHub", google: "Continue with Google", vercel: "Continue with Vercel" }[provider];
  await page.getByRole("button", { name: label }).first().click();
  await page.waitForURL((u) => u.pathname === "/app", { timeout: 30_000 });
}

const CONNECT_FIRST_HEADLINE = "Spooky watches your Vercel crons and deploys.";

test.setTimeout(90_000);

test("the homepage leads with GitHub, and Vercel and Google are one click away (D41)", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Continue with GitHub" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
  await page.getByRole("button", { name: "Other ways to sign in" }).first().click();
  await expect(page.getByRole("button", { name: "Continue with Vercel" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" }).first()).toBeVisible();
});

for (const provider of ["github", "google"] as const) {
  test(`a brand-new ${provider} sign-in lands on /app with the setup card, once`, async ({ browser }) => {
    const who = person(provider);
    expect((await rows(who.email)).users).toHaveLength(0);

    const first = await browser.newContext();
    const page = await first.newPage();
    await queue(who);
    await signIn(page, provider);
    // T5: the lead card, in the words onboarding.tsx renders, with the one green button above the fold at both sizes.
    await expect(page.getByText("Watch any URL").first()).toBeVisible();
    await expect(page.getByText(CONNECT_FIRST_HEADLINE)).toHaveCount(0);
    await firstScreen(page, `no-arrival-${provider}`, "Add a URL");
    await otherWaysReachable(page);
    await tabsFitAndScroll(page);

    const after = await rows(who.email);
    expect(after.users).toHaveLength(1);
    expect(after.accounts).toBe(1);
    expect(after.connections).toBe(0);
    expect(await catches(who.email)).toEqual({ incidents: 0, findings: 0, jobs: 0, checks: 0, alerts: 0 });
    await first.close();

    // Same person, fresh browser: the same account, not a second one.
    const second = await browser.newContext();
    const again = await second.newPage();
    await queue(who);
    await signIn(again, provider);
    const twice = await rows(who.email);
    expect(twice.users).toEqual(after.users);
    expect(twice.accounts).toBe(1);
    await second.close();
  });
}

// The signed-in first screens, proven and photographed. The PNGs go to e2e/shots (git-ignored) and the
// workflow uploads them as the `onboarding-shots` artifact.
const SHOTS = `${process.cwd()}/e2e/shots/`; // playwright runs from apps/web
const SIZES = [[1440, 900], [390, 844]] as const;

/**
 * T5: at 1440x900 and 390x844 the first screen has exactly one green button, it is the lead's, it sits above the
 * fold with the page unscrolled, and "Other ways to set up" is closed. Photographs both sizes for the artifact.
 */
async function firstScreen(page: Page, name: string, primaryLabel: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    const primary = page.locator(".is-primary:visible");
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText(primaryLabel);
    const box = await primary.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(h);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole("button", { name: "Other ways to set up" })).toHaveAttribute("aria-expanded", "false");
    await exampleRow(page, h);
    await page.screenshot({ path: `${SHOTS}${name}-${w}x${h}.png` });
    shots.push(`${name}-${w}x${h}.png`);
  }
  await exampleGeometry(page);
}

/** The PNGs this run took, by name. The matrix test at the end checks them against the arrivals. */
const shots: string[] = [];

/**
 * T5b: one Example row under the lead card, above the fold, plainly an example (visible label and aria-label), with
 * nothing in it to click, and its green is the pair glyph's, never a button's.
 */
async function exampleRow(page: Page, height: number) {
  const row = page.getByRole("group", { name: /not your data/ });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute("aria-label", /Example of a past Spooky catch, not your data/);
  await expect(row.getByText("Example: our production, Nov 9", { exact: true })).toBeVisible();
  // T5c: drawn, not boxed: no border, one svg with two dots and one line.
  await expect(row).toHaveCSS("border-top-width", "0px");
  await expect(row.locator("svg circle")).toHaveCount(2);
  await expect(row.locator("svg line")).toHaveCount(1);
  await expect(row.getByText("22:30:55 UTC")).toBeVisible();
  await expect(row.getByText("22:40:43 UTC")).toBeVisible();
  await expect(row.getByText("9m 48s")).toBeVisible();
  await expectTimesOneLine(row);
  await expect(row.getByText("Your first catch lands here.")).toBeVisible();
  await expect(row.locator("a, button, [role=button], [role=link], .is-primary")).toHaveCount(0);
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y + box!.height).toBeLessThanOrEqual(height);
  // One primary above the fold, and it is still the lead card's.
  await expect(page.locator(".is-primary:visible")).toHaveCount(1);
}

/**
 * T5e: the Example row reads like the homepage trace in small, at 360, 390 and 1440. Visible elements only.
 * example-left-edge, example-strings, example-readout-centered, example-words-edge.
 */
async function exampleGeometry(page: Page) {
  for (const w of [360, 390, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    const row = page.getByRole("group", { name: /not your data/ });
    // example-strings
    for (const t of ["Example: our production, Nov 9", "Deploy failed", "Fix live", "9m 48s"]) await expect(row.getByText(t, { exact: true }).locator("visible=true")).toHaveCount(1);
    const g = await row.evaluate((el) => {
      const rect = (n: Element | null) => {
        const r = n!.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(n!).lineHeight) || parseFloat(getComputedStyle(n!).fontSize) * 1.2;
        return { l: r.left, r: r.right, t: r.top, b: r.bottom, cx: (r.left + r.right) / 2, h: r.height, lh };
      };
      const byText = (t: string) => [...el.querySelectorAll("p, span")].find((n) => n.textContent === t) ?? null;
      const dots = el.querySelectorAll("svg circle");
      const line = el.querySelector("svg line");
      return {
        red: rect(dots[0]),
        green: rect(dots[1]),
        line: rect(line),
        heading: rect(document.getElementById("setup-title")),
        card: rect(el.previousElementSibling),
        readout: rect(byText("9m 48s")),
        fail: rect(byText("Deploy failed")),
        live: rect(byText("Fix live")),
      };
    });
    const at = `at ${w}`;
    // example-left-edge
    expect(Math.abs(g.red.l - g.heading.l), `red dot left vs Setup left ${at}`).toBeLessThanOrEqual(1);
    expect(Math.abs(g.green.r - g.card.r), `green dot right vs card right ${at}`).toBeLessThanOrEqual(1);
    // example-readout-centered
    expect(Math.abs(g.readout.cx - g.line.cx), `readout center vs line center ${at}`).toBeLessThanOrEqual(2);
    expect(g.readout.b, `readout above the line ${at}`).toBeLessThanOrEqual(g.line.t);
    // example-words-edge: each word's outer edge on its dot's outer edge, one line each.
    expect(Math.abs(g.fail.l - g.red.l), `Deploy failed left vs red dot left ${at}`).toBeLessThanOrEqual(1);
    expect(Math.abs(g.live.r - g.green.r), `Fix live right vs green dot right ${at}`).toBeLessThanOrEqual(1);
    expect(g.fail.h, `Deploy failed one line ${at}`).toBeLessThanOrEqual(g.fail.lh * 1.3);
    expect(g.live.h, `Fix live one line ${at}`).toBeLessThanOrEqual(g.live.lh * 1.3);
    expect(g.fail.b, `Deploy failed above its dot ${at}`).toBeLessThanOrEqual(g.red.t);
    expect(g.live.b, `Fix live above its dot ${at}`).toBeLessThanOrEqual(g.green.t);
    expect(g.fail.r <= g.live.l || g.live.r <= g.fail.l, `the two words do not overlap ${at}`).toBe(true);
  }
  // Later steps in the same test expect the phone size firstScreen ended on.
  await page.setViewportSize({ width: 390, height: 844 });
}

/** The disclosure opens from the keyboard, and the other doors are one click behind it. */
async function otherWaysReachable(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const button = page.getByRole("button", { name: "Other ways to set up" });
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "true");
  for (const name of ["Connect Vercel", "Install on GitHub"]) await expect(page.getByRole("link", { name, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy the setup line" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect with an agent" })).toHaveAttribute("href", "/app/agents?connect=1");
  await page.keyboard.press("Enter");
  await expect(button).toHaveAttribute("aria-expanded", "false");
}

/** At 390 the tab bar scrolls sideways on its own; the page never does, and at the end the last label is whole. */
/** T5d example-times-one-line: each time is one line (height <= 1.3 x line-height) and sits inside the row. */
async function expectTimesOneLine(row: Locator) {
  for (const t of ["22:30:55 UTC", "22:40:43 UTC"]) {
    const m = await row.getByText(t).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const rowBox = el.closest("[role=group]")!.getBoundingClientRect();
      const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.2;
      return { h: r.height, lh, inside: r.left >= rowBox.left - 0.5 && r.right <= rowBox.right + 0.5 };
    });
    expect(m.h, `${t} height ${m.h} vs line-height ${m.lh}`).toBeLessThanOrEqual(m.lh * 1.3);
    expect(m.inside, `${t} inside the row`).toBe(true);
  }
}

/** T5d tabs-fit-360-plus and tabs-tap-44: from 360 px up every tab sits inside the bar, nothing scrolls, no fade. */
async function tabsFit(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  const nav = page.getByRole("navigation", { name: "App" });
  const fade = page.getByTestId("tab-fade");
  await expect(nav).toHaveAttribute("data-more", "false");
  await expect(fade).toHaveAttribute("data-more", "false");
  await expect.poll(() => fade.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(0);
  const m = await nav.evaluate((el) => {
    const bar = el.getBoundingClientRect();
    return {
      sw: el.scrollWidth,
      cw: el.clientWidth,
      tabs: [...el.querySelectorAll("a")].map((a) => {
        const r = a.getBoundingClientRect();
        return { name: a.textContent, w: r.width, h: r.height, inside: r.left >= bar.left - 0.5 && r.right <= bar.right + 0.5 };
      }),
    };
  });
  expect(m.tabs).toHaveLength(6);
  expect(m.sw, `nav scrollWidth at ${width}`).toBeLessThanOrEqual(m.cw);
  for (const t of m.tabs) {
    expect(t.inside, `tab ${t.name} fully inside the bar at ${width}`).toBe(true);
    expect(t.w, `tab ${t.name} width at ${width}`).toBeGreaterThanOrEqual(44);
    expect(t.h, `tab ${t.name} height at ${width}`).toBeGreaterThanOrEqual(44);
  }
  const doc = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(doc.sw).toBeLessThanOrEqual(doc.cw);
}

async function tabsFitAndScroll(page: Page) {
  for (const w of [360, 375, 390, 412]) await tabsFit(page, w);
  await page.setViewportSize({ width: 360, height: 844 });
  await expectTimesOneLine(page.getByRole("group", { name: /not your data/ }));
  // tabs-scroll-below-360: today's scroll and fade stay.
  await page.setViewportSize({ width: 320, height: 844 });
  const nav = page.getByRole("navigation", { name: "App" });
  const fade = page.getByTestId("tab-fade");
  await expect(fade).toHaveAttribute("data-more", "true");
  await expect(fade).toHaveCSS("pointer-events", "none");
  await expect.poll(() => fade.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(1);
  expect((await fade.boundingBox())!.width).toBe(32);
  // tab-label-not-clipped: with the fade showing, a tab is clear of it, fully off the bar, or under it.
  const tabs = await nav.evaluate((el) => {
    const bar = el.getBoundingClientRect();
    const f = document.querySelector("[data-testid=tab-fade]") as HTMLElement;
    return { fadeOpacity: Number(getComputedStyle(f).opacity), edge: bar.right - 32, bar: bar.right, tabs: [...el.querySelectorAll("a")].map((a) => ({ name: a.textContent, left: a.getBoundingClientRect().left, right: a.getBoundingClientRect().right })) };
  });
  for (const t of tabs.tabs) {
    const clear = t.right <= tabs.edge + 0.5;
    const off = t.left >= tabs.bar - 0.5;
    expect(clear || off || tabs.fadeOpacity === 1, `tab ${t.name} is not clipped without the fade`).toBe(true);
  }
  await nav.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect(nav).toHaveAttribute("data-more", "false");
  await expect.poll(() => fade.evaluate((el) => Number(getComputedStyle(el).opacity))).toBe(0);
  const last = page.getByRole("link", { name: "Settings", exact: true });
  const [n, l] = [await nav.boundingBox(), await last.boundingBox()];
  expect(n).not.toBeNull();
  expect(l).not.toBeNull();
  expect(l!.x).toBeGreaterThanOrEqual(n!.x);
  expect(l!.x + l!.width).toBeLessThanOrEqual(n!.x + n!.width - 16);
  await last.click();
  await page.waitForURL((u) => u.pathname === "/app/settings");
}

test("B14: arriving on /monitor-json-endpoint, then signing in, shows the JSON goal at /app", async ({ browser }) => {
  const who = person("github", "arrival");
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  // No query string: the landing path alone is the arrival.
  await page.goto("/monitor-json-endpoint");
  await expect.poll(() => page.evaluate(() => window.sessionStorage.getItem("sp.arrival"))).toContain("/monitor-json-endpoint");
  await queue(who);
  await signIn(page, "github");
  const goal = page.getByText("You came to watch a JSON endpoint.");
  await expect(goal).toBeVisible({ timeout: 20_000 });
  // B16: on a phone the goal is on the first screen without scrolling, and its button is the only primary.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Have your agent do it" })).toBeVisible();
  const box = await goal.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.locator(".is-primary:visible")).toHaveCount(1);
  await expect(page.locator(".is-primary:visible")).toHaveText("Have your agent do it");
  await firstScreen(page, "arrival-json-goal", "Have your agent do it");
  expect(await catches(who.email)).toEqual({ incidents: 0, findings: 0, jobs: 0, checks: 0, alerts: 0 });
  // T5b: the lead card is the same shape as the others: one sentence, a full-width button (at 390), nothing beside it.
  const lead = page.getByRole("heading", { name: "You came to watch a JSON endpoint." });
  await expect(lead).toBeVisible();
  const btn = await page.getByRole("button", { name: "Have your agent do it" }).boundingBox();
  const card = await lead.locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]").boundingBox();
  expect(btn).not.toBeNull();
  expect(card).not.toBeNull();
  expect(btn!.width).toBeGreaterThan(card!.width - 60);
  await expect(page.getByRole("link", { name: "Or add it here" })).toBeHidden();
  // The second action moved into "Other ways to set up", and it works.
  await page.getByRole("button", { name: "Other ways to set up" }).click();
  const here = page.getByRole("link", { name: "Or add it here" });
  await expect(here).toBeVisible();
  await expect(here).toHaveAttribute("href", "/app/jobs?add=json");
  await here.click();
  await page.waitForURL((u) => u.pathname === "/app/jobs" && u.search.includes("add=json"));
  await ctx.close();
});

test("connect-first: a brand-new Vercel sign-in lands on one screen with one action, Connect Vercel", async ({ browser }) => {
  const who = person("vercel");
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await queue(who);
  await signIn(page, "vercel");
  const after = await rows(who.email);
  expect(after.users).toHaveLength(1);
  expect(after.accounts).toBe(1);
  expect(after.connections).toBe(0);
  expect((await pool.query(`select provider_id from account where user_id = any($1)`, [after.users])).rows).toEqual([{ provider_id: "vercel" }]);
  await expect(page.getByRole("heading", { name: CONNECT_FIRST_HEADLINE })).toBeVisible({ timeout: 20_000 });
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    // Exactly one primary button, "Connect Vercel", into the install path.
    const primary = page.locator(".is-primary:visible");
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText("Connect Vercel");
    await expect(primary).toHaveAttribute("href", "/api/connect/vercel/start?ref=cf1");
    await expect(page.getByRole("link", { name: "Paste a token instead" })).toHaveAttribute("href", "/app/settings?vercel=open#vercel");
    // Nothing else above the fold: today's cards and the agent banner stay away.
    for (const gone of ["Watch any URL", "Add a URL", "Connect your coding agent", "Other ways to set up"]) await expect(page.getByText(gone)).toHaveCount(0);
    await expect(page.getByRole("group", { name: /not your data/ })).toHaveCount(0);
    await expect(page.getByText("mock, not shipped")).toHaveCount(0);
    for (const el of [page.getByRole("heading", { name: CONNECT_FIRST_HEADLINE }), primary]) {
      const box = await el.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.y + box!.height).toBeLessThanOrEqual(h);
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: `${SHOTS}connect-first-vercel-${w}x${h}.png` });
    shots.push(`connect-first-vercel-${w}x${h}.png`);
  }
  expect(await catches(who.email)).toEqual({ incidents: 0, findings: 0, jobs: 0, checks: 0, alerts: 0 });
  await ctx.close();
});

// arrival-matrix-floor (REVIEW.md, Dec 9: a gate that can pass while checking nothing is not a gate). The arrivals are
// JSON goal, Vercel sign-in, GitHub and Google, each photographed at two sizes. Last in the file, so it runs after them.
test("arrival-matrix-floor: 4 arrivals at 2 sizes made 8 photographed first screens", async () => {
  const names = ["arrival-json-goal", "connect-first-vercel", "no-arrival-github", "no-arrival-google"];
  const want = names.flatMap((n) => SIZES.map(([w, h]) => `${n}-${w}x${h}.png`));
  const made = [...new Set(shots)];
  const onDisk = want.filter((f) => existsSync(`${SHOTS}${f}`));
  console.log(`arrival-matrix-floor: ${names.length} arrivals x ${SIZES.length} sizes = ${want.length} runs; ran ${made.length}; PNGs on disk ${onDisk.length}`);
  expect(want).toHaveLength(8);
  expect(made.sort()).toEqual([...want].sort());
  expect(onDisk.length).toBeGreaterThanOrEqual(8);
});
