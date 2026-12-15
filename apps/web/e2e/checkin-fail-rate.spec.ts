import { expect, test, type Page } from "@playwright/test";
import { E2E } from "./ports";

const run = Date.now().toString().slice(-9);
const who = {
  provider: "github" as const,
  id: `78${run}`,
  login: `fail-rate-${run}`,
  name: `Fail Rate ${run}`,
  email: `fail-rate-${run}@e2e.spookyparticles.test`,
};

async function signIn(page: Page) {
  const queued = await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(who) });
  expect(queued.ok).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((url) => url.pathname === "/app", { timeout: 30_000 });
}

test("counted failures turn a check-in red", async ({ page }) => {
  await signIn(page);
  const name = `Fail rate job ${run}`;
  const createdResponse = await page.request.post("/api/v1/checkins", { data: { name, periodMinutes: 1440, graceMinutes: 30 } });
  expect(createdResponse.status()).toBe(201);
  const created = await createdResponse.json() as { job: { id: string; pingUrl: string } };
  const ping = new URL(created.job.pingUrl);

  for (let index = 0; index < 6; index++) {
    const response = await page.request.get(`${ping.pathname}?ok=1&failed=9`);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, status: "down" });
  }

  const jobsResponse = await page.request.get("/api/v1/checkins");
  const jobs = await jobsResponse.json() as { jobs: { id: string; status: string; lastNote: string | null; okCount24h: number | null; failedCount24h: number | null; failRate24h: number | null }[] };
  expect(jobs.jobs.find((job) => job.id === created.job.id)).toMatchObject({
    status: "down",
    lastNote: "fail rate 90% (54 of 60) over 24h, limit 10%",
    okCount24h: 6,
    failedCount24h: 54,
    failRate24h: 90,
  });

  await page.goto("/app/jobs");
  const row = page.locator(`#job-${created.job.id}`);
  await expect(row.getByText(name, { exact: true })).toBeVisible();
  await expect(row.getByText("fail rate too high", { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(row.getByText("90% failed, 54 of 60, 24h", { exact: true }).filter({ visible: true })).toBeVisible();
});
