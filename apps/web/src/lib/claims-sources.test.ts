/**
 * B22e: facts tied to the code. Each claims.txt line with a `source:` or `trust:` field is checked against the
 * code it cites: the number on the page must EQUAL the constant (or registry length), and a read-only claim's
 * definition must hold no write path. Log-only by default like the rest of the claims check
 * (CLAIMS_CHECK_MODE=enforce makes a miss fail); the proofs that a changed constant fails its claim always run.
 * Reads source files only. Makes no outside calls.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { norm, sentences } from "./claims-check";
import { checkSource, loadSources, numberAfter, numberToken, sourceFor, type Resolve, type Source } from "./claims-source";

const root = process.cwd();
const mode = process.env.CLAIMS_CHECK_MODE === "enforce" ? "enforce" : "log";

/** Imports `<module>#<export>` from src/ (the real module, not a test mock); a function export is called. */
const resolveReal: Resolve = async (ref) => {
  const [mod, name] = ref.split("#");
  const exported = ((await vi.importActual(`@/${mod}`)) as Record<string, unknown>)[name];
  if (exported === undefined) throw new Error(`${mod} does not export ${name}`);
  return typeof exported === "function" ? await (exported as () => unknown)() : exported;
};

/** The sentences of the public files that carry the sourced claims, as the claims check reads them. */
function liveSentences(): string[] {
  const out: string[] = [];
  for (const f of ["src/app/llms.txt/route.ts", "src/app/agents.md/route.ts"]) {
    out.push(...sentences(readFileSync(path.join(root, f), "utf8").replace(/^\s*- /gm, "").replace(/\\`/g, "")));
  }
  const terms = /description: "([^"]+)"/.exec(readFileSync(path.join(root, "src/app/terms/page.tsx"), "utf8"));
  if (terms) out.push(...sentences(terms[1]));
  return out;
}

const sources = loadSources();
const live = liveSentences();

describe("source-tied claims (B22e)", () => {
  // Never log-only: a renamed or deleted constant, an unreadable file or a thrown scan fails here in every mode.
  it("every cited source resolves with the real resolver and returns a number, a list or no violations", async () => {
    expect(sources.size).toBeGreaterThanOrEqual(8);
    for (const [key, source] of sources) {
      const value = await resolveReal(source.ref);
      if (source.kind === "trust") expect(value, `${source.ref} for "${key.slice(0, 50)}"`).toEqual([]);
      else expect(typeof value === "number" || Array.isArray(value), `${source.ref} for "${key.slice(0, 50)}"`).toBe(true);
    }
    await expect(resolveReal("lib/public-fixes#NO_SUCH_CONSTANT")).rejects.toThrow("does not export");
  });


  it("lists ten sourced claims: six numbers and four trust claims", () => {
    const kinds = [...sources.values()].map((s) => s.kind);
    expect(kinds.filter((k) => k === "number")).toHaveLength(6);
    expect(kinds.filter((k) => k === "trust")).toHaveLength(4);
  });

  it(`every sourced claim is on the site and equals its source (mode: ${mode})`, async () => {
    const problems: string[] = [];
    for (const [key, source] of sources) {
      const matches = live.filter((s) => sourceFor(s, new Map([[key, source]]))?.key === key);
      if (!matches.length) problems.push(`claims-check: sourced claim "${key.slice(0, 80)}" is not on the site any more`);
      for (const s of matches) for (const m of await checkSource(s, source, resolveReal)) problems.push(`claims-check: ${m.reason} ("${m.sentence.slice(0, 80)}")`);
    }
    for (const p of problems) console.log(p);
    if (mode === "enforce") expect(problems).toEqual([]);
    else expect(Array.isArray(problems)).toBe(true);
  });

  it("a changed source value fails its claim: a number that is one off, a list that lost a name, a trust source with a violation", async () => {
    let numbers = 0;
    let trusts = 0;
    for (const [key, source] of sources) {
      for (const s of live.filter((x) => sourceFor(x, new Map([[key, source]]))?.key === key)) {
        const real = await resolveReal(source.ref);
        if (source.kind === "trust") {
          trusts++;
          expect(await checkSource(s, source, async () => ["a write path"])).toHaveLength(1);
          expect(await checkSource(s, source, async () => [])).toEqual([]);
        } else {
          numbers++;
          const claimed = numberAfter(s, source.anchor) as number;
          expect(await checkSource(s, source, async () => claimed)).toEqual([]);
          expect(await checkSource(s, source, async () => claimed + 1)).toHaveLength(1);
          expect(await checkSource(s, source, async () => claimed - 1)).toHaveLength(1);
          if (Array.isArray(real)) expect(await checkSource(s, source, async () => real.slice(1))).toHaveLength(1);
        }
      }
    }
    expect(numbers).toBeGreaterThanOrEqual(6);
    expect(trusts).toBeGreaterThanOrEqual(2);
  });

  it("a mocked constant fails the real claim: MAX_LIVE_ACCOUNTS at 150 says 200 is wrong", async () => {
    const [key, source] = [...sources].find(([, s]) => s.kind === "number" && s.ref === "lib/public-fixes#MAX_LIVE_ACCOUNTS") as [string, Source];
    const sentence = live.find((s) => sourceFor(s, new Map([[key, source]]))?.key === key) as string;
    expect(sentence).toContain("up to 200 accounts");
    expect(await checkSource(sentence, source, async () => 200)).toEqual([]);
    const misses = await checkSource(sentence, source, async () => 150);
    expect(misses).toHaveLength(1);
    expect(misses[0].reason).toBe("sentence says 200, lib/public-fixes#MAX_LIVE_ACCOUNTS is 150");
  });

  it("a source that cannot be read fails its claim", async () => {
    const [, source] = [...sources][0];
    const misses = await checkSource("x has 3 tools", source, async () => { throw new Error("gone"); });
    expect(misses[0].reason).toContain("could not be read: gone");
  });

  it("reads number words and digits after an anchor", () => {
    expect(numberToken("forty-one")).toBe(41);
    expect(numberToken("thirty")).toBe(30);
    expect(numberToken("nine")).toBe(9);
    expect(numberToken("200")).toBe(200);
    expect(numberToken("page")).toBeNull();
    expect(numberAfter(norm("Each uncached request for one page recomputes up to 200 accounts."), "recomputes up to")).toBe(200);
    expect(numberAfter(norm("Write keys get forty-one more: a, b."), "get")).toBe(41);
    expect(numberAfter(norm("Nothing here."), "get")).toBeNull();
  });
});
