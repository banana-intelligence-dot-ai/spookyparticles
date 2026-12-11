// B22f: weekly check that each outside source behind a public claim still says what we quote.
// facts.md lines of kind "outside source" look like:
//   - <fact>. (outside source: <url>; checked: <date>; phrase: "<quoted phrase>")
// Fetches each URL with a plain GET (no token, no cookie) and fails if the phrase is gone.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FACTS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps/web/claims/facts.md");
const ENTITIES = { "&amp;": "&", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">", "&nbsp;": " " };

/** Plain, one-space text of a page: tags and scripts gone, common entities decoded. */
export function pageText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|quot|#x27|#39|apos|lt|gt|nbsp);/g, (m) => ENTITIES[m])
    .replace(/\s+/g, " ")
    .trim();
}

/** The outside-source facts in a facts.md text: { fact, url, checked, phrase }. */
export function parseOutsideSources(md) {
  const out = [];
  for (const line of md.split("\n")) {
    const m = /^- (.*?)\s*\(outside source: (https:\/\/\S+?); checked: (\d{4}-\d{2}-\d{2}); phrase: "([^"]+)"\)\s*$/.exec(line);
    if (m) out.push({ fact: m[1], url: m[2], checked: m[3], phrase: m[4] });
  }
  return out;
}

export function phraseStillThere(html, phrase) {
  return pageText(html).includes(phrase);
}

async function main() {
  const sources = parseOutsideSources(readFileSync(FACTS, "utf8"));
  if (!sources.length) throw new Error("no outside-source facts found in facts.md");
  let failed = 0;
  for (const s of sources) {
    const res = await fetch(s.url, { method: "GET", headers: { "user-agent": "spookyparticles-claims-check/1.0" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (!res.ok) { console.log(`FAIL ${s.url} answered ${res.status}`); failed++; continue; }
    if (phraseStillThere(await res.text(), s.phrase)) console.log(`ok   ${s.url} still says "${s.phrase}" (checked ${s.checked})`);
    else { console.log(`FAIL ${s.url} no longer says "${s.phrase}" (fact: ${s.fact})`); failed++; }
  }
  if (failed) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
