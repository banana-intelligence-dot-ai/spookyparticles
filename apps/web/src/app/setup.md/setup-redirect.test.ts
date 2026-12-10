import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// QA walk 2026-12-10: /setup was a 404 for people who typed it without ".md".
describe("/setup redirect", () => {
  const config = readFileSync(path.join(__dirname, "../../../next.config.ts"), "utf8");

  it("sends /setup to /setup.md permanently (308)", () => {
    expect(config).toMatch(/\{ source: "\/setup", destination: "\/setup\.md", permanent: true \}/);
  });

  it("does not catch /setup-md, the explainer page", () => {
    expect(config).not.toMatch(/source: "\/setup[^"]*:path/);
    expect(config).not.toMatch(/source: "\/setup-md"/);
  });
});
