import { expect, test, type Page } from "@playwright/test";
import { neonConfig, Pool } from "@neondatabase/serverless";
import { E2E } from "./ports";

neonConfig.wsProxy = () => `${E2E.host}:${E2E.dbProxyPort}/v1`;
neonConfig.useSecureWebSocket = false;
neonConfig.pipelineTLS = false;
neonConfig.pipelineConnect = false;

const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e" });
test.afterAll(() => pool.end());

const run = Date.now().toString().slice(-9);
const who = {
  provider: "github" as const,
  id: `76${run}`,
  login: `unclaimed-${run}`,
  name: `Unclaimed ${run}`,
  email: `unclaimed-${run}@e2e.spookyparticles.test`,
};
const failingWho = {
  provider: "github" as const,
  id: `77${run}`,
  login: `unclaimed-fail-${run}`,
  name: `Unclaimed Fail ${run}`,
  email: `unclaimed-fail-${run}@e2e.spookyparticles.test`,
};

async function queue(identity = who) {
  const response = await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(identity) });
  expect(response.ok).toBe(true);
}

let lastSignInStart = 0;
async function startGitHubSignIn(page: Page) {
  const wait = lastSignInStart + 10_500 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastSignInStart = Date.now();
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
}

test.setTimeout(90_000);

test("unclaimed check-in: create, ping, status, sign in on /link, claim, job is owned", async ({ request, browser }) => {
  const name = `E2E nightly ${run}`;
  const createdResponse = await request.post("/api/v1/checkins/unclaimed", {
    data: { name, periodMinutes: 1440, graceMinutes: 30, client: "claude-code" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json() as { pingUrl: string; claimLink: string; expiresAt: string };
  expect(created.expiresAt).toBeTruthy();

  const pingUrl = new URL(created.pingUrl);
  const claimUrl = new URL(created.claimLink);
  expect(pingUrl.origin).toBe(E2E.appUrl);
  expect(claimUrl.origin).toBe(E2E.appUrl);
  const token = pingUrl.pathname.split("/").at(-1)!;

  const alertsBefore = Number((await pool.query<{ count: string }>("select count(*) as count from alerts")).rows[0].count);
  const pingResponse = await request.get(pingUrl.pathname);
  expect(pingResponse.status()).toBe(200);
  expect(await pingResponse.json()).toMatchObject({ ok: true, claimed: false });

  const statusResponse = await request.get(`${pingUrl.pathname}/status`);
  expect(statusResponse.status()).toBe(200);
  expect(await statusResponse.json()).toMatchObject({ ok: true, pings: 1, claimed: false });
  const alertsAfter = Number((await pool.query<{ count: string }>("select count(*) as count from alerts")).rows[0].count);
  expect(alertsAfter).toBe(alertsBefore);
  expect((await pool.query("select user_id from checkin_jobs where token = $1", [token])).rows).toHaveLength(0);

  await queue();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${claimUrl.pathname}${claimUrl.search}${claimUrl.hash}`);
  await expect(page).toHaveURL((url) => url.pathname === "/link" && url.search === "?claim");
  await expect(page.getByRole("heading", { name: "Sign in to claim this check-in." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with GitHub" })).toBeVisible();

  await startGitHubSignIn(page);
  await page.waitForURL((url) => url.pathname === "/link" && url.search === "?claim", { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Claim this check-in" })).toBeVisible();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Claimed\./ })).toBeVisible();

  const users = await pool.query<{ id: string }>(`select id from "user" where email = $1`, [who.email]);
  expect(users.rows).toHaveLength(1);
  const jobs = await pool.query<{ id: string; user_id: string }>("select id, user_id from checkin_jobs where token = $1", [token]);
  expect(jobs.rows).toHaveLength(1);
  expect(jobs.rows[0].user_id).toBe(users.rows[0].id);
  const unclaimed = await pool.query<{ claimed_at: Date | null; claimed_job_id: string | null }>("select claimed_at, claimed_job_id from unclaimed_checkins where token = $1", [token]);
  expect(unclaimed.rows).toHaveLength(1);
  expect(unclaimed.rows[0].claimed_at).not.toBeNull();
  expect(unclaimed.rows[0].claimed_job_id).toBe(jobs.rows[0].id);

  const claimedPing = await request.get(pingUrl.pathname);
  expect(claimedPing.status()).toBe(200);
  expect(await claimedPing.json()).toMatchObject({ ok: true });
  const pings = await pool.query<{ kind: string }>("select kind from checkin_pings where job_id = $1 order by at", [jobs.rows[0].id]);
  expect(pings.rows).toEqual([{ kind: "ok" }, { kind: "ok" }]);

  const code = claimUrl.hash.slice(1);
  const claimedAgain = await page.request.post("/api/v1/checkins/claim", {
    data: { code },
    headers: { "sec-fetch-site": "same-origin" },
  });
  expect(claimedAgain.status()).toBe(409);
  await context.close();
});

test("unclaimed check-in: claim while failing, then fail and ok pings alert down and back", async ({ request, browser }) => {
  const name = `E2E failing ${run}`;
  const createdResponse = await request.post("/api/v1/checkins/unclaimed", {
    data: { name, periodMinutes: 1440, graceMinutes: 30, client: "claude-code" },
  });
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json() as { pingUrl: string; claimLink: string };
  const pingUrl = new URL(created.pingUrl);
  const claimUrl = new URL(created.claimLink);
  const token = pingUrl.pathname.split("/").at(-1)!;

  const firstFail = await request.get(`${pingUrl.pathname}/fail`);
  expect(firstFail.status()).toBe(200);
  expect(await firstFail.json()).toMatchObject({ ok: true, claimed: false, status: "unclaimed" });

  await queue(failingWho);
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${claimUrl.pathname}${claimUrl.search}${claimUrl.hash}`);
  await expect(page.getByRole("heading", { name: "Sign in to claim this check-in." })).toBeVisible();
  await startGitHubSignIn(page);
  await page.waitForURL((url) => url.pathname === "/link" && url.search === "?claim", { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "Claim this check-in" })).toBeVisible();
  await page.getByRole("button", { name: "Claim", exact: true }).click();
  await expect(page.getByRole("heading", { name: /^Claimed\./ })).toBeVisible();

  const jobs = await pool.query<{ id: string; user_id: string }>("select id, user_id from checkin_jobs where token = $1", [token]);
  expect(jobs.rows).toHaveLength(1);
  const job = jobs.rows[0];

  const fail = await request.get(`${pingUrl.pathname}/fail`);
  expect(fail.status()).toBe(200);
  expect(await fail.json()).toMatchObject({ ok: true, status: "down", recovered: false });
  const down = await pool.query("select id from alerts where user_id = $1 and kind = 'job_failed' and payload->>'jobId' = $2", [job.user_id, job.id]);
  expect(down.rows).toHaveLength(1);

  const ok = await request.get(pingUrl.pathname);
  expect(ok.status()).toBe(200);
  expect(await ok.json()).toMatchObject({ ok: true, status: "up", recovered: true });
  const back = await pool.query("select id from alerts where user_id = $1 and kind = 'job_recovered' and payload->>'jobId' = $2", [job.user_id, job.id]);
  expect(back.rows).toHaveLength(1);
  await context.close();
});
