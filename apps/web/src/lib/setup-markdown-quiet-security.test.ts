import { expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));

import { setupMarkdown } from "./setup-markdown";

it("loads the saved key and sends the quiet-check authorization header on stdin", () => {
  const check = setupMarkdown().split("\n").find((line) => line.includes("/api/v1/quiet/check")) ?? "";

  expect(check).toContain("security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null || cat ~/.config/spooky/agent-key");
  expect(check).toMatch(/KEY="\$\([^)]*security find-generic-password[^)]*\|\| cat ~\/\.config\/spooky\/agent-key\)"/);
  expect(check).toContain("printf 'Authorization: Bearer %s\\n' \"$KEY\" | curl -fsS -H @- https://spookyparticles.com/api/v1/quiet/check");
  expect(check).not.toMatch(/curl[^`\n]*Bearer\s+\$/);
});
