import { expect, test } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;
const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });
test.afterAll(async () => {
  await pool.end();
  // The three sign-ins below use up the sign-in limit (3 in 10 seconds), so the next file starts after it resets.
  await new Promise((done) => setTimeout(done, 11_000));
});
test.setTimeout(120_000);

test("a Vercel login waits for Add and Cancel saves nothing", async ({ page }) => {
  const run = Date.now().toString().slice(-9);
  const first = { provider: "github", id: `81${run}`, login: `first-${run}`, name: `First ${run}`, email: `first-${run}@e2e.spookyparticles.test` };
  const second = { provider: "vercel", id: `vcadd${run}`, login: `second-${run}`, name: `Second ${run}`, email: `second-${run}@e2e.spookyparticles.test` };
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(first) })).ok).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((url) => url.pathname === "/app");
  const userId = (await pool.query<{ id: string }>(`select id from "user" where email = $1`, [first.email])).rows[0].id;
  const count = async () => Number((await pool.query(`select count(*) as n from account where user_id = $1`, [userId])).rows[0].n);
  expect(await count()).toBe(1);

  for (const choice of ["Cancel", "Add"] as const) {
    expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(second) })).ok).toBe(true);
    await page.goto("/app/settings");
    await page.getByRole("button", { name: "Add Vercel" }).click();
    await page.waitForURL((url) => url.pathname === "/app/confirm-login");
    await expect(page.getByRole("heading", { name: "Add login" })).toBeVisible();
    await expect(page.getByText(second.name)).toBeVisible();
    await expect(page.getByText(second.email)).toBeVisible();
    await expect(page.getByRole("main").getByText(first.email)).toBeVisible();
    await expect(page.getByRole("button", { name: "Add", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeVisible();
    expect(await count()).toBe(1);
    const savedPending = (await page.context().cookies()).find((cookie) => cookie.name === "sp_pending_login")?.value;
    expect(savedPending).toBeTruthy();
    const shown = await page.locator('input[name="login"]').inputValue();
    await page.getByRole("button", { name: choice, exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/app/settings");
    expect(await count()).toBe(choice === "Add" ? 2 : 1);
    if (choice === "Cancel") {
      const session = (await page.context().cookies()).filter((cookie) => cookie.name.startsWith("better-auth"));
      const replay = await page.request.post("/app/confirm-login/action", {
        headers: { origin: E2E.appUrl, cookie: [...session.map((cookie) => `${cookie.name}=${cookie.value}`), `sp_pending_login=${savedPending}`].join("; ") },
        form: { choice: "add", login: shown }, maxRedirects: 0,
      });
      expect(replay.headers().location).toContain("message=unavailable");
      expect(await count()).toBe(1);
    }
  }
});

test("two simultaneous Adds create one login row", async ({ page }) => {
  const run = Date.now().toString().slice(-9);
  const first = { provider: "github", id: `82${run}`, login: `first-${run}`, name: `First ${run}`, email: `first-${run}@e2e.spookyparticles.test` };
  const second = { provider: "vercel", id: `vcparallel${run}`, login: `second-${run}`, name: `Second ${run}`, email: `second-${run}@e2e.spookyparticles.test` };
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(first) })).ok).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((url) => url.pathname === "/app");
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(second) })).ok).toBe(true);
  await page.goto("/app/settings");
  await page.getByRole("button", { name: "Add Vercel" }).click();
  await page.waitForURL((url) => url.pathname === "/app/confirm-login");
  const cookies = (await page.context().cookies()).map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  const shown = await page.locator('input[name="login"]').inputValue();
  const request = () => page.request.post("/app/confirm-login/action", {
    headers: { origin: E2E.appUrl, cookie: cookies }, form: { choice: "add", login: shown }, maxRedirects: 0,
  });
  const responses = await Promise.all([request(), request()]);
  expect(responses.map((response) => response.status())).toEqual([303, 303]);
  const rows = await pool.query(`select user_id from account where provider_id = 'vercel' and account_id = $1`, [second.id]);
  expect(rows.rows).toHaveLength(1);
});

test("Add acts only on the login its page shows", async ({ page, context }) => {
  const run = Date.now().toString().slice(-9);
  const login = (key: string, provider: string) => ({ provider, id: `${key}${run}`, login: `${key}-${run}`, name: `Name ${key} ${run}`, email: `${key}-${run}@e2e.spookyparticles.test` });
  const next = async (who: ReturnType<typeof login>) => expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(who) })).ok).toBe(true);
  const first = { ...login("main", "github"), id: `83${run}` };
  const [older, newer] = [login("older", "vercel"), login("newer", "vercel")];
  await next(first);
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((url) => url.pathname === "/app");
  const start = async (tab: typeof page, who: typeof older) => {
    await next(who);
    await tab.goto("/app/settings");
    await tab.getByRole("button", { name: "Add Vercel" }).click();
    await tab.waitForURL((url) => url.pathname === "/app/confirm-login");
    await expect(tab.getByText(who.email)).toBeVisible();
  };
  await start(page, older);
  const second = await context.newPage();
  await start(second, newer);
  const saved = async () => (await pool.query<{ account_id: string }>(`select account_id from account where account_id = any($1)`, [[older.id, newer.id]])).rows.map((row) => row.account_id);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(newer.email)).toBeVisible();
  expect(await saved()).toEqual([]);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/app/settings");
  expect(await saved()).toEqual([newer.id]);
});
