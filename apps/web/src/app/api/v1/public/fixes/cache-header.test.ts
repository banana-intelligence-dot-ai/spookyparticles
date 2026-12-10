import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

// B22e: the route's cache header comes from the constants the public pages' "6 minutes" is tied to.
it("sends the cache header built from PUBLIC_FIXES_CACHE_CONTROL", () => {
  const src = readFileSync(path.join(process.cwd(), "src/app/api/v1/public/fixes/route.ts"), "utf8");
  expect(src).toContain('"cache-control": PUBLIC_FIXES_CACHE_CONTROL');
  expect(src).not.toMatch(/s-maxage=\d/);
});
