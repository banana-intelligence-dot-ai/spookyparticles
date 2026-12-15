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

test("facts.md outside sources each carry a url, a check date and a phrase, and keep the Vercel token facts", () => {
  const md = readFileSync(new URL("../apps/web/claims/facts.md", import.meta.url), "utf8");
  const found = parseOutsideSources(md);
  assert.ok(found.length >= 2);
  for (const f of found) {
    assert.match(f.url, /^https:\/\//);
    assert.match(f.checked, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(f.phrase.length > 0);
  }
  const vercel = found.filter((f) => f.url === "https://vercel.com/docs/accounts/access-tokens");
  assert.deepEqual(vercel.map((f) => f.phrase), ["The token can read and write", "The token can only read and write"]);
  for (const f of vercel) assert.equal(f.checked, "2026-12-10");
});
