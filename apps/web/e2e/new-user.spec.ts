/**
 * #109: a brand-new person signs in with GitHub (then Google) through Better Auth's real callback,
 * lands on /app, sees the setup card, and has a users row with no connections. Signing in again as
 * the same person reuses that account. The provider is the fake OAuth server in e2e/harness.ts.
 */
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
const person = (provider: Provider) => ({
  provider,
  id: provider === "github" ? `7${run}` : `10${run}`,
  login: `fresh-${provider}-${run}`,
  name: `Fresh ${provider} ${run}`,
  email: `fresh-${provider}-${run}@e2e.spookyparticles.test`,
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
    // The setup card's first step, in the words onboarding.tsx renders.
    await expect(page.getByText("Connect a host").first()).toBeVisible();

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
