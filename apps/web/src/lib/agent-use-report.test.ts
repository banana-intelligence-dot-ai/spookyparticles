import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("prints every outside row before ours, unknown and before-split rows", () => {
  const script = readFileSync(join(__dirname, "../../../../scripts/agent-use.sh"), "utf8");

  expect(script).toMatch(/order by\s+case who[\s\S]*?end,\s+day desc,\s+door, agent/);
});
