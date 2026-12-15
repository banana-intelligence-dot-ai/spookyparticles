/**
 * Word budget for the signed-in app at 390px ("less words": the amount of words is the biggest sign of
 * a vibe-coded product). Signs in as a fresh fake-provider test user (e2e/harness.ts), never a real
 * account, and counts the words in <main>. Log-only unless WORD_CAP_ENFORCE=1.
 * TODO: flip to blocking on 2026-12-17
 */
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { E2E } from "./ports";

// Per-screen budgets: the counts after the Settings pass, rounded up to the next 10.
const BUDGET: Record<string, number> = { Now: 60, History: 100, Projects: 80, Agents: 70, Settings: 300 };
const SCREENS: [string, string][] = [
  ["Now", "/app"],
  ["History", "/app/history"],
  ["Projects", "/app/projects"],
  ["Agents", "/app/agents"],
  ["Settings", "/app/settings"],
];

test("signed-in screens stay under their word budget at 390px", async ({ page }) => {
  test.setTimeout(120_000);
  const run = Date.now().toString().slice(-9);
  const who = { provider: "github", id: `79${run}`, login: `words-${run}`, name: `Words ${run}`, email: `words-${run}@e2e.spookyparticles.test` };
  expect((await fetch(`${E2E.oauthUrl}/__next`, { method: "POST", body: JSON.stringify(who) })).ok).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.getByRole("button", { name: "Continue with GitHub" }).first().click();
  await page.waitForURL((u) => u.pathname === "/app", { timeout: 30_000 });

  const over: string[] = [];
  for (const [name, path] of SCREENS) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("main")).toBeVisible();
    const words = await page.evaluate(() => (document.querySelector("main") as HTMLElement).innerText.split(/\s+/).filter(Boolean).length);
    console.log(`app words ${name} = ${words} (budget ${BUDGET[name]})`);
    if (name === "Settings" && process.env.WORDS_SHOT) {
      mkdirSync(process.env.WORDS_SHOT.replace(/\/[^/]*$/, ""), { recursive: true });
      await page.screenshot({ path: process.env.WORDS_SHOT, fullPage: true });
    }
    if (words > BUDGET[name]) over.push(`${name} ${words} > ${BUDGET[name]}`);
  }
  // A person pasting a token reads the notices first: they open with the token form.
  await page.goto("/app/settings");
  await expect(page.getByText("Vercel tokens cannot be made read-only; they carry your role.")).toBeHidden();
  await page.getByRole("button", { name: "Add a read token" }).click();
  await expect(page.getByText("Vercel tokens cannot be made read-only; they carry your role.")).toBeVisible();
  await expect(page.getByText("The token is encrypted at rest. To revoke, delete it at Vercel; revoking here wipes our copy.")).toBeVisible();
  await page.getByRole("button", { name: "Add Cloudflare token" }).click();
  await expect(page.getByText("The token is encrypted at rest. To revoke, delete it at Cloudflare; revoking here wipes our copy.")).toBeVisible();

  if (process.env.WORD_CAP_ENFORCE === "1") expect(over).toEqual([]);
  else if (over.length) console.warn(`Over word budget: ${over.join(", ")}`);
});
