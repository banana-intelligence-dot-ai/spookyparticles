/**
 * First connect: a brand-new person signs in with Vercel and installs the integration. Their Now screen says
 * "N jobs now watched", lists exactly those N crons, and offers one "Connect your agent" button. A reconnect
 * still says N, with one event. A token job that already watches one of the crons is not watched twice.
 *
 * The Vercel API is the fake in e2e/harness.ts (fake ids, three crons in two projects). Written red first
 * on master: nothing there reads the fake, so no install ever lists a cron.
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
test.setTimeout(120_000);

const N = 3;
const run = Date.now().toString().slice(-9);
const person = (tag: string) => ({ provider: "vercel", id: `vcfr${tag}${run}`, login: `firstrun-${tag}-${run}`, name: `First Run ${tag} ${run}`, email: `firstrun-${tag}-${run}${tag === "plain" ? "" : "+spookytest"}@e2e.spookyparticles.test` });

// Better Auth's sign-in limit stays on: wait out the window between sign-ins.
let lastStart = 0;
async function signInWithVercel(page: Page, who: ReturnType<typeof person>) {
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(who) })).ok).toBe(true);
  await page.goto("/");
  const wait = lastStart + 10_500 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastStart = Date.now();
  await page.getByRole("button", { name: "Other ways to sign in" }).first().click();
  await page.getByRole("button", { name: "Continue with Vercel" }).first().click();
  await page.waitForURL((u) => u.pathname === "/app", { timeout: 30_000 });
}

/**
 * The real start route, then the callback with a fake code in place of Vercel's consent page. The browser pane
 * cannot answer a redirect to vercel.com, so the start answer is read here and its state cookie is handed to the browser.
 */
async function installIntegration(page: Page, who: ReturnType<typeof person>) {
  const start = await page.request.get("/api/connect/vercel/start?ref=h7", { maxRedirects: 0 });
  expect(start.status()).toBe(307);
  const state = new URL(start.headers().location).searchParams.get("state") ?? "";
  for (const h of start.headersArray().filter((x) => x.name.toLowerCase() === "set-cookie")) {
    const [pair] = h.value.split(";");
    const at = pair.indexOf("=");
    await page.context().addCookies([{ name: pair.slice(0, at), value: pair.slice(at + 1), domain: E2E.host, path: "/api/connect", httpOnly: true, secure: false, sameSite: "Lax" }]);
  }
  const to = new URL("/api/connect/vercel/callback", E2E.appUrl);
  to.search = new URLSearchParams({ code: `fake-code-${who.id}`, configurationId: "icfg_fake", state }).toString();
  await page.goto(to.toString());
  await page.waitForURL((u) => u.pathname.startsWith("/app/settings"), { timeout: 30_000 });
}

async function userId(email: string) {
  return (await pool.query<{ id: string }>(`select id from "user" where email = $1`, [email])).rows[0].id;
}
const events = async (id: string) => Number((await pool.query(`select count(*) as n from usage_events where user_id = $1 and event = 'first_run_autowatch'`, [id])).rows[0].n);
const liveJobs = async (id: string) => Number((await pool.query(`select count(*) as n from checkin_jobs where user_id = $1 and status <> 'retired'`, [id])).rows[0].n);

async function expectResult(page: Page, n: number) {
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: `${n} jobs now watched` })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("list", { name: "Watched jobs" }).getByRole("listitem")).toHaveCount(n);
  await expect(page.getByRole("link", { name: "Connect your agent" })).toHaveCount(1);
}

test("a first install says how many jobs are watched, lists them, and offers one next step", async ({ page }) => {
  const who = person("a");
  await signInWithVercel(page, who);
  const id = await userId(who.email);
  await installIntegration(page, who);
  await expectResult(page, N);
  expect(await events(id)).toBe(1);
  expect(await liveJobs(id)).toBe(N);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByRole("heading", { name: `${N} jobs now watched` })).toBeVisible();
  await page.screenshot({ path: process.env.FIRST_RUN_SHOT ?? "first-run-390.png" });

  // A reconnect is the same install again: still N, one event, no new jobs.
  await installIntegration(page, who);
  await expectResult(page, N);
  expect(await events(id)).toBe(1);
  expect(await liveJobs(id)).toBe(N);
});

test("a token job that already watches a cron is not watched twice", async ({ page }) => {
  const who = person("b");
  await signInWithVercel(page, who);
  const id = await userId(who.email);
  await pool.query(
    `insert into checkin_jobs (user_id, name, token, source, period_minutes, grace_minutes, project, path, schedule, vercel_project_id, external_ref)
     values ($1, 'fake-web: /api/cron/digest', $2, 'vercel', 1440, 65, 'fake-web', '/api/cron/digest', '0 6 * * *', 'prj_fake_web', 'prj_fake_web:/api/cron/digest:/api/cron/digest')`,
    [id, `tok-${run}-b`],
  );
  await installIntegration(page, who);
  await expectResult(page, N);
  expect(await events(id)).toBe(1);
  expect(await liveJobs(id)).toBe(N);
});

test("an account without +spookytest gets master's flow: crons watched, no result screen, no event", async ({ page }) => {
  const who = person("plain");
  await signInWithVercel(page, who);
  const id = await userId(who.email);
  await installIntegration(page, who);
  await page.goto("/app");
  await expect(page.getByRole("heading", { name: `${N} jobs now watched` })).toHaveCount(0);
  expect(await events(id)).toBe(0);
  expect(await liveJobs(id)).toBe(N);
  const identities = Number((await pool.query(`select count(*) as n from checkin_jobs where user_id = $1 and vercel_project_id is not null`, [id])).rows[0].n);
  expect(identities).toBe(0);
});
