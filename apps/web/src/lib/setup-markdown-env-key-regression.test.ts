import { expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));

import { setupMarkdown } from "./setup-markdown";

it("uses the environment key before falling back to the saved key and sends the header on stdin", () => {
  const check = setupMarkdown().split("\n").find((line) => line.includes("/api/v1/quiet/check")) ?? "";
  const environmentKey = check.indexOf("SPOOKY_API_KEY");
  const savedKey = check.indexOf("security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null || cat ~/.config/spooky/agent-key");
  const keySelection = check.slice(0, savedKey);

  expect(environmentKey).toBeGreaterThanOrEqual(0);
  expect(savedKey).toBeGreaterThan(environmentKey);
  expect(keySelection).toMatch(/KEY=.*SPOOKY_API_KEY/);
  expect(keySelection).toMatch(/:-|\|\||\belse\b/);
  expect(check).toContain("printf 'Authorization: Bearer %s\\n' \"$KEY\" | curl -fsS -H @- https://spookyparticles.com/api/v1/quiet/check");
  expect(check).not.toMatch(/curl[^`\n]*Bearer\s+\$/);
});
