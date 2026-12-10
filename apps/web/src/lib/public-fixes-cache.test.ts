import { expect, it } from "vitest";
import { PUBLIC_FIXES_CACHE_CONTROL, publicFixesMaxCacheMinutes } from "./public-fixes-cache";

it("the fix feed header is built from the constants, and the longest cache is 6 minutes", () => {
  expect(PUBLIC_FIXES_CACHE_CONTROL).toBe("public, max-age=0, s-maxage=60, stale-while-revalidate=300");
  expect(publicFixesMaxCacheMinutes()).toBe(6);
});
