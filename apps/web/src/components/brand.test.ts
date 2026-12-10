import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Wordmark } from "./brand";

describe("Wordmark", () => {
  it("never wraps to two lines", () => {
    const src = readFileSync(new URL("./brand.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/shrink-0[^"]*whitespace-nowrap[^"]*font-sans/);
  });

  it("is the full words and one green full stop, on every page, with no short form", () => {
    const html = renderToStaticMarkup(createElement(Wordmark, {}));
    expect(html).toContain("spooky particles");
    expect(html).toContain("bg-accent");
    expect(html).not.toContain("sr-only");
    // A smaller size under 340 px is fine; hiding any of the words is not.
    expect(html).not.toMatch(/max-\[\d+px\]:(sr-only|hidden)/);
    expect(html).not.toContain("<svg");
  });
});
