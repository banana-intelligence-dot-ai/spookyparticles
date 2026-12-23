/**
 * Fresh-user sign-in e2e (#109): `next build && next start` against a throwaway Postgres with the real
 * migrations, and a fake OAuth server (e2e/harness.ts). Run from apps/web: `npm run e2e`.
 * Needs E2E_DATABASE_URL pointing at a local, empty Postgres (CI: a service container).
 *
 * Every value below is a fixed test placeholder for the fake provider, not a credential.
 */
import { defineConfig } from "@playwright/test";
import { E2E } from "./e2e/ports";

const databaseUrl = process.env.E2E_DATABASE_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/spooky_e2e";

const appEnv: Record<string, string> = {
  CI: "true",
  SPOOKY_E2E: "1",
  CLAUDE_SETUP_OPEN: "1",
  SPOOKY_E2E_OAUTH_URL: E2E.oauthUrl,
  SPOOKY_E2E_DB_PROXY: E2E.dbProxyUrl,
  DATABASE_URL: databaseUrl,
  BETTER_AUTH_URL: E2E.appUrl,
  BETTER_AUTH_SECRET: "spooky-e2e-fixed-test-value-not-a-secret-0123456789",
  GITHUB_CLIENT_ID: "e2e-github-client",
  GITHUB_CLIENT_SECRET: "e2e-github-placeholder",
  GOOGLE_CLIENT_ID: "e2e-google-client",
  GOOGLE_CLIENT_SECRET: "e2e-google-placeholder",
  VERCEL_APP_CLIENT_ID: "e2e-vercel-client",
  VERCEL_APP_CLIENT_SECRET: "e2e-vercel-placeholder",
  // Throwaway test values, never real ones: they only make vercelIntegrationConfig() truthy so the
  // "Connect Vercel" card renders (B15). Nothing here reaches Vercel.
  VERCEL_INTEGRATION_SLUG: "e2e-fake-integration",
  VERCEL_INTEGRATION_CLIENT_ID: "e2e-fake-integration-client",
  VERCEL_INTEGRATION_CLIENT_SECRET: "e2e-fake-integration-placeholder",
  // A fixed test key (32 bytes of 7) so a fake install can seal its fake token. Opens nothing outside this run.
  SP_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
};

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [["list"]],
  use: { baseURL: E2E.appUrl, trace: "off" },
  webServer: [
    {
      command: "node --import tsx e2e/harness.ts",
      url: `${E2E.oauthUrl}/__health`,
      env: { E2E_DATABASE_URL: databaseUrl },
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
    {
      command: `npm --prefix ../../packages/tier0 run build && npx next build && npx next start -H ${E2E.host} -p ${E2E.appPort}`,
      url: E2E.appUrl,
      env: appEnv,
      timeout: 600_000,
      reuseExistingServer: false,
      stdout: "pipe",
    },
  ],
});
