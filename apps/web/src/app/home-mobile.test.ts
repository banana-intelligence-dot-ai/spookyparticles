import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

describe("homepage first screen on phones", () => {
  it("has one sign-in block, with a single primary Get started link back to it", () => {
    expect(page.match(/<WaysIn id=/g)).toHaveLength(1);
    expect(page).toMatch(/id="closing-sign-in" href="#sign-in"[^>]*buttonStyles.ink[^>]*>Get started<\/a>/);
    expect(page).toContain('<WaysIn id="sign-in"');
    expect(page.indexOf("<Trace />")).toBeLessThan(page.indexOf('<WaysIn id="sign-in"'));
  });

  it("moves the way in above the trace with CSS order below 768 px only", () => {
    expect(css).toMatch(/@media \(max-width: 767px\) \{[^@]*\.hero > \.hero-ways \{\s*order: 1;[^@]*\.hero > \.trace \{\s*order: 2;/);
  });

  it("keeps the top bar's way in at every width and drops only the count below 360 px", () => {
    expect(page).toMatch(/<div className="max-\[359px\]:hidden max-\[400px\]:\[&_\.pair-glyph\]:hidden">\s*<LiveCount initial=\{initial\} \/>\s*<\/div>\s*\}\s*action=\{<NavSignIn/);
  });
});
