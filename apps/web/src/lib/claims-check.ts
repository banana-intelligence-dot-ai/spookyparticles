/**
 * B22: the public-claims gate. Every public claim sentence must be listed in claims/claims.txt, mapped to a
 * phrase that appears in claims/facts.md. Ported from Banana's scripts/claims_check.py. Pure functions only;
 * the test (claims-check.test.ts) gathers the lines from source.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

export type Line = { where: string; text: string };
export type Miss = { where: string; sentence: string; reason: "unlisted" | "phrase-not-in-facts" };

export const CLAIMS_DIR = path.join(process.cwd(), "claims");

/** Plain, lowercase, one-space text. Strips markdown links, code ticks, bold and tags. */
export function norm(text: string): string {
  return normKeep(text).toLowerCase();
}

/** Same as norm, but keeps the letter case (used to write facts as the site words them). */
export function normKeep(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*]{1,3}/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** Splits at . ! ? followed by a space, except after common abbreviations. */
export function sentences(text: string): string[] {
  const t = norm(text).replace(/\b(e\.g|i\.e|vs|etc)\.\s/g, (m) => m.replace(". ", ".\u0000"));
  return t
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.replace(/\u0000/g, " ").trim())
    .filter(Boolean);
}

/** Loads `sentence || facts phrase` pairs. Blank lines and # comments are skipped. */
export function loadClaims(file = path.join(CLAIMS_DIR, "claims.txt")): Map<string, string> {
  const allowed = new Map<string, string>();
  for (const raw of readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim() || raw.startsWith("#")) continue;
    const at = raw.indexOf("||");
    if (at < 0) continue;
    allowed.set(norm(raw.slice(0, at)), norm(raw.slice(at + 2).split("||")[0]).replace(/^"|"$/g, ""));
  }
  return allowed;
}

export function loadFacts(file = path.join(CLAIMS_DIR, "facts.md")): string {
  return norm(readFileSync(file, "utf8"));
}

/** A listed sentence ending in " ..." stands for every sentence that starts with the text before it (a sentence that lists tool names). */
export const LIST_MARK = " ...";
function wildcardPhrase(sentence: string, allowed: Map<string, string>): string | undefined {
  for (const [key, phrase] of allowed) if (key.endsWith(LIST_MARK) && sentence.startsWith(key.slice(0, -LIST_MARK.length + 1))) return phrase;
  return undefined;
}

/** Every sentence of every line must be listed, and its phrase must still be in the facts. */
export function findMisses(lines: Line[], allowed: Map<string, string>, facts: string): Miss[] {
  const misses: Miss[] = [];
  for (const { where, text } of lines) {
    for (const s of sentences(text)) {
      const phrase = allowed.get(s) ?? wildcardPhrase(s, allowed);
      if (phrase === undefined) misses.push({ where, sentence: s, reason: "unlisted" });
      else if (!facts.includes(phrase)) misses.push({ where, sentence: s, reason: "phrase-not-in-facts" });
    }
  }
  return misses;
}

export const missLine = (m: Miss) =>
  m.reason === "unlisted"
    ? `claims-check: unlisted sentence "${m.sentence}" in ${m.where}`
    : `claims-check: facts no longer back sentence "${m.sentence}" in ${m.where}`;

const NAMES_SPOOKY = /spooky|spookyparticles\.com/;

/** The sentences of a body that make a claim for Spooky: ones that name it, plus a sentence that starts with "It" or "We" right after one. */
export function spookySentences(text: string): string[] {
  const out: string[] = [];
  let prev = false;
  for (const raw of rawSentences(text)) {
    const s = raw.toLowerCase();
    const keep: boolean = NAMES_SPOOKY.test(s) || (prev && /^(it|we)\b/.test(s));
    if (keep) out.push(raw);
    prev = keep;
  }
  return out;
}

/** The sentences of a text with their original case, split exactly as sentences() splits them. */
export function rawSentences(text: string): string[] {
  const t = normKeep(text).replace(/\b(e\.g|i\.e|vs|etc)\.\s/gi, (m) => m.replace(". ", ".\u0000"));
  return t
    .split(/(?<=[.!?])\s+/)
    .map((x) => x.replace(/\u0000/g, " ").trim())
    .filter(Boolean);
}
