/** No-login browser check for code blocks (T4): `next start` only, no database. Run from apps/web after `npx next build`: `npx playwright test --config playwright.nowrap.config.ts`. */
import { defineConfig } from "@playwright/test";

const port = Number(process.env.NOWRAP_PORT ?? 3917);
export default defineConfig({
  testDir: "./e2e",
  testMatch: "code-wrap.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: { command: `npx next start -H 127.0.0.1 -p ${port}`, url: `http://127.0.0.1:${port}`, timeout: 120_000, reuseExistingServer: false },
});
