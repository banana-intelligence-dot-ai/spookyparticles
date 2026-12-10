import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { publicFixesMaxCacheMinutes } from "@/lib/public-fixes-cache";

// B22e: agents.md states the fix feed's longest cache from the route's constants.
it("agents.md says the fix feed may be cached for the minutes the header allows", () => {
  const src = readFileSync(path.join(process.cwd(), "src/app/agents.md/route.ts"), "utf8");
  expect(src).toContain(`may be cached for up to ${publicFixesMaxCacheMinutes()} minutes.`);
});
