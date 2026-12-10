import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

/**
 * Test 6, in the CI-safe form: no git needed. Nothing under the Vercel install and callback routes
 * (src/app/api/connect/vercel), and no install library file, names the new offer module.
 */
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}

it("the install and callback routes do not import or mention the crons offer", () => {
  const routes = files(join(process.cwd(), "src/app/api/connect/vercel")).filter((f) => !f.endsWith("install-route-untouched.test.ts"));
  expect(routes.length).toBeGreaterThan(0);
  for (const file of [...routes, join(process.cwd(), "src/lib/vercel-install-checkins.ts"), join(process.cwd(), "src/lib/connection-resync.ts")]) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/vercel-crons-offer|vercel-crons-card|watchFoundCrons|findUnwatchedCrons|connect-vercel-card|connectVercel|signedInWithVercel/);
  }
});
