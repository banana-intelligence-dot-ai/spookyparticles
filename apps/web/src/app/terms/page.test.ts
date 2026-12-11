/** The terms description matches what the code does (D44): reads only, except the fix and backup workflow dispatches. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("terms description names the one exception", () => {
  const src = readFileSync(path.join(process.cwd(), "src/app/terms/page.tsx"), "utf8");
  expect(src).toContain("The rules for using Spooky Particles: reads only, except starting the fix workflow and the backup workflow you set up, your data, and our liability.");
});
