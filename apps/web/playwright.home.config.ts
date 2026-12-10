/** Homepage-only Playwright run: no database, no fake OAuth. `next build && next start -p 3101`, then `npx playwright test -c playwright.home.config.ts`. */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "home-*.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: process.env.HOME_URL ?? "http://127.0.0.1:3101" },
});
