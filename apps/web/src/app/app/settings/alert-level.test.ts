import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nothingReaches } from "./alert-level-model";

const source = readFileSync(join(import.meta.dirname, "alert-level.tsx"), "utf8");

describe("Alerts settings section (fails on master)", () => {
  it("offers the two choices and both switches in the brief's words, with no em or en dashes", () => {
    for (const line of ["Only what needs me", "Spooky tells you only when it can't fix something itself.", "Everything", "Email my sign-in address", "Daily digest of what Spooky fixed", "Nothing will reach you."]) expect(source).toContain(line);
    expect(source).not.toMatch(/[\u2013\u2014]/);
  });
  it("warns only when the account email is off and no channel is set", () => {
    expect(nothingReaches({ account_email: false }, 0)).toBe(true);
    expect(nothingReaches({ account_email: false }, 1)).toBe(false);
    expect(nothingReaches({ account_email: true }, 0)).toBe(false);
  });
});
