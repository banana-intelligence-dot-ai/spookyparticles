// Run: node --test scripts/claims-outside-sources.test.mjs
// No network: the page is a string.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { phraseStillThere, parseOutsideSources } from "./claims-outside-sources.mjs";

test("the phrase is found through tags and entities, and missing when the page changes", () => {
  const page = "<p>Team Limited to a single team. <b>The token can</b> read and write that team&#x27;s resources</p>";
  assert.equal(phraseStillThere(page, "The token can read and write"), true);
  assert.equal(phraseStillThere("<p>The token can only read.</p>", "The token can read and write"), false);
});

test("facts.md carries the Vercel token fact as an outside source with a check date", () => {
  const md = readFileSync(new URL("../apps/web/claims/facts.md", import.meta.url), "utf8");
  const found = parseOutsideSources(md);
  assert.equal(found.length, 2);
  for (const f of found) {
    assert.equal(f.url, "https://vercel.com/docs/accounts/access-tokens");
    assert.equal(f.checked, "2026-12-10");
  }
  assert.deepEqual(found.map((f) => f.phrase), ["The token can read and write", "The token can only read and write"]);
});
