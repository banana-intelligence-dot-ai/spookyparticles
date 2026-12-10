/**
 * B22e: facts tied to the code. A claims.txt line may carry a third field:
 *   `source: <module>#<export> after "<anchor>"`  a number the code holds (a constant, or a function returning a
 *                                                  number or a list), read from the number written after the anchor
 *   `trust: <module>#<export>`                     a function returning the violations found in a read-only
 *                                                  definition; an empty list means the claim holds
 * <module> is a path under src/ (for example lib/public-fixes). The sentence's number must EQUAL the source's
 * value, so a changed constant fails its claim. Pure functions; the resolver is injected (the test imports).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { CLAIMS_DIR, LIST_MARK, norm } from "./claims-check";

export type Source = { kind: "number"; ref: string; anchor: string } | { kind: "trust"; ref: string };
export type SourceMiss = { sentence: string; reason: string };
export type Resolve = (ref: string) => Promise<unknown>;

/** The `source:` / `trust:` field of each claims.txt line, keyed by the normalized sentence. */
export function loadSources(file = path.join(CLAIMS_DIR, "claims.txt")): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    const parts = raw.split("||");
    if (raw.startsWith("#") || parts.length < 3) continue;
    const field = parts[2].trim();
    const num = /^source:\s*(\S+#\S+)\s+after\s+"([^"]+)"$/.exec(field);
    const trust = /^trust:\s*(\S+#\S+)$/.exec(field);
    if (num) out.set(norm(parts[0]), { kind: "number", ref: num[1], anchor: norm(num[2]) });
    else if (trust) out.set(norm(parts[0]), { kind: "trust", ref: trust[1] });
  }
  return out;
}

/** The source for a live sentence: an exact listing, or a listing that ends in " ..." and is a prefix of it. */
export function sourceFor(sentence: string, sources: Map<string, Source>): { key: string; source: Source } | null {
  const exact = sources.get(sentence);
  if (exact) return { key: sentence, source: exact };
  for (const [key, source] of sources) if (key.endsWith(LIST_MARK) && sentence.startsWith(key.slice(0, -LIST_MARK.length + 1))) return { key, source };
  return null;
}

const UNITS =["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** "200", "5", "thirty", "forty-one" to a number; null for anything else. */
export function numberToken(token: string): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  const u = UNITS.indexOf(token);
  if (u >= 0) return u;
  const m = /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(one|two|three|four|five|six|seven|eight|nine))?$/.exec(token);
  return m ? TENS.indexOf(m[1]) * 10 + (m[2] ? UNITS.indexOf(m[2]) : 0) : null;
}

/** The number written right after the anchor phrase in a sentence. */
export function numberAfter(sentence: string, anchor: string): number | null {
  const s = norm(sentence);
  const at = s.indexOf(anchor);
  if (at < 0) return null;
  const next = s.slice(at + anchor.length).trim().split(/\s+/)[0]?.replace(/[:,.;]+$/, "") ?? "";
  return numberToken(next);
}

/** The names a sentence lists after its first colon, when it lists any. */
export function listedNames(sentence: string): string[] {
  const s = norm(sentence);
  const at = s.indexOf(": ");
  if (at < 0) return [];
  return s.slice(at + 2).replace(/\.$/, "").split(",").map((x) => x.trim()).filter(Boolean);
}

/** Checks one sentence against what its source holds right now. An empty list means the claim matches the code. */
export async function checkSource(sentence: string, source: Source, resolve: Resolve): Promise<SourceMiss[]> {
  const miss = (reason: string): SourceMiss[] => [{ sentence, reason }];
  let value: unknown;
  try {
    value = await resolve(source.ref);
  } catch (err) {
    return miss(`source ${source.ref} could not be read: ${(err as Error).message}`);
  }
  if (source.kind === "trust") {
    if (!Array.isArray(value)) return miss(`trust source ${source.ref} did not return a list of violations`);
    return value.length ? miss(`trust source ${source.ref} is not read-only: ${value.join("; ")}`) : [];
  }
  const claimed = numberAfter(sentence, source.anchor);
  if (claimed === null) return miss(`no number after "${source.anchor}" in the sentence`);
  const actual = Array.isArray(value) ? value.length : value;
  if (typeof actual !== "number") return miss(`source ${source.ref} is not a number or a list`);
  if (claimed !== actual) return miss(`sentence says ${claimed}, ${source.ref} is ${actual}`);
  if (Array.isArray(value)) {
    const listed = listedNames(sentence).sort().join(",");
    const held = value.map((v) => String(v).toLowerCase()).sort().join(",");
    if (listed && listed !== held) return miss(`names listed in the sentence differ from ${source.ref}`);
  }
  return [];
}
