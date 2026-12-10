import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Wordmark", () => {
  it("never wraps to two lines", () => {
    const src = readFileSync(new URL("./brand.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/shrink-0[^"]*whitespace-nowrap[^"]*font-mono/);
  });
});
