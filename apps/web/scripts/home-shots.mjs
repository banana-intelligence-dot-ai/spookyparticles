/**
 * Before/after screenshots of the homepage first screen (390x844 and 1440x900, settled), for PR evidence.
 * Not a test: run against a running `next start` and upload the PNGs as a CI artifact or PR attachment.
 *   HOME_URL=http://127.0.0.1:3101 node scripts/home-shots.mjs <name> [outDir]
 * The public fixes feed is mocked, as in e2e/home-mobile.spec.ts, so runs are comparable.
 */
import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const [name = "shot", out = "shots"] = process.argv.slice(2);
const url = process.env.HOME_URL ?? "http://127.0.0.1:3101";
const feed = { fixed: 245, loopClosed: 25, medianMinutes: 20, since: "2026-11-10T00:00:00.000Z", fixes: [{ id: "f1", at: "2026-12-08T12:00:00.000Z", what: "Scheduled job went quiet", minutes: 20, agent: true, checked: true }], more: false, checkedAt: "2026-12-09T12:00:00.000Z" };

mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
for (const [w, h, wait] of [[390, 844, 600], [1440, 900, 5000]]) {
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  await page.route("**/api/v1/public/fixes*", (r) => r.fulfill({ json: feed }));
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("header a[href='#live-fixes']", { state: "attached" });
  await page.waitForTimeout(wait);
  await page.screenshot({ path: `${out}/${name}-${w}.png` });
  await page.close();
}
await browser.close();
