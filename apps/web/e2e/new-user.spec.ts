/**
 * #109: a brand-new person signs in with GitHub (then Google) through Better Auth's real callback,
 * lands on /app, sees the setup card, and has a users row with no connections. Signing in again as
 * the same person reuses that account. The provider is the fake OAuth server in e2e/harness.ts.
 */
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;
const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });
test.afterAll(() => pool.end());

type Provider = "github" | "google";
const run = Date.now().toString().slice(-9);
const person = (provider: Provider, tag = "") => ({
  provider,
  id: provider === "github" ? `7${tag === "" ? "" : tag === "arrival" ? 8 : 9}${run}` : `10${run}`,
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
  const label = provider === "github" ? "Continue with GitHub" : "Continue with Google";
  await page.getByRole("button", { name: label }).first().click();
  await page.waitForURL((u) => u.pathname === "/app", { timeout: 30_000 });
}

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
    await firstScreen(page, `no-arrival-${provider}`, "Add a URL");
    await otherWaysReachable(page);
    await tabBarReachesSettings(page);

    const after = await rows(who.email);
    expect(after.users).toHaveLength(1);
    expect(after.accounts).toBe(1);
    expect(after.connections).toBe(0);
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
    await page.screenshot({ path: `${SHOTS}${name}-${w}x${h}.png` });
  }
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
async function tabBarReachesSettings(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  const page_ = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(page_.sw).toBeLessThanOrEqual(page_.cw);
  const nav = page.getByRole("navigation", { name: "App" });
  await nav.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
  });
  await expect(nav).toHaveAttribute("data-more", "false");
  const last = page.getByRole("link", { name: "Settings", exact: true });
  const [n, l] = [await nav.boundingBox(), await last.boundingBox()];
  expect(n).not.toBeNull();
  expect(l).not.toBeNull();
  expect(l!.x).toBeGreaterThanOrEqual(n!.x);
  expect(l!.x + l!.width).toBeLessThanOrEqual(n!.x + n!.width + 1);
  await nav.evaluate((el) => {
    el.scrollLeft = 0;
  });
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
  await ctx.close();
});

test("B16: a Vercel sign-in with no Vercel connection puts Connect Vercel in Setup row 1, as the one primary", async ({ browser }) => {
  const who = person("github", "vercel");
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await queue(who);
  await signIn(page, "github");
  // The fake server cannot be Vercel's sign-in, so record this account's provider as vercel directly. No
  // connection row exists, which is the case the row is for.
  const changed = await pool.query(`update account set provider_id = 'vercel' where user_id in (select id from "user" where email = $1)`, [who.email]);
  expect(changed.rowCount).toBe(1);
  expect((await rows(who.email)).connections).toBe(0);
  await page.reload();
  const line = page.getByText("Signing in with Vercel doesn't link your projects. Connect it and Spooky finds your crons.");
  await expect(line).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Connect Vercel to find your crons" })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  const connect = page.getByRole("link", { name: "Connect Vercel", exact: true });
  await expect(connect).toBeVisible();
  const row = page.getByRole("heading", { name: "Connect a host" });
  for (const el of [row, line, connect]) {
    const box = await el.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
  }
  await expect(page.locator(".is-primary:visible")).toHaveCount(1);
  await expect(connect).toHaveClass(/\bis-primary\b/);
  await firstScreen(page, "connect-vercel-card", "Connect Vercel");
  await ctx.close();
});
