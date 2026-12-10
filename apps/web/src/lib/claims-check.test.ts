/**
 * B22: the public-claims gate. Every public claim sentence (homepage hero and meta, the llms.txt summary,
 * each answer page's description and first paragraph) must be listed in claims/claims.txt with a phrase that
 * appears in claims/facts.md. Log-only by default (CLAIMS_CHECK_MODE=log): a miss prints a line and the test
 * passes. CLAIMS_CHECK_MODE=enforce makes a miss fail. Make no outside calls: this reads source files only.
 */
import { createElement } from "react";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { LOOP_CHIP_CLAIMS } from "./claims";
import { findMisses, loadClaims, loadFacts, missLine, norm, rawSentences, sentences, spookySentences, type Line } from "./claims-check";
import { listReferencePages } from "./reference-pages";
import { DOCS_PAGES } from "@/app/docs/pages";
import { HOW_PAGES } from "@/app/how/pages";

const mocks = vi.hoisted(() => ({ publicFeed: vi.fn() }));
vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("@/lib/public-fixes", () => ({ publicFeed: mocks.publicFeed }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children?: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("@/app/sign-in", () => ({ NavSignIn: () => null, SignIn: () => null }));
vi.mock("@/app/_landing/signin-notice", () => ({ SignInNotice: () => null }));
vi.mock("@/app/_landing/paste-prompt", () => ({ PastePrompt: () => null }));
vi.mock("@/lib/env", () => ({ vercelIntegrationConfig: () => null, vercelSignInConfig: () => null }));
vi.mock("@/lib/vercel-integration", () => ({ vercelInstallStartUrl: () => "/install" }));

import Landing, { metadata as homeMetadata } from "@/app/page";

const root = process.cwd();
const mode = process.env.CLAIMS_CHECK_MODE === "enforce" ? "enforce" : "log";

/** The first paragraph of an answer page's markdown: skips front matter, the # heading and blank lines. */
export function firstParagraph(md: string): string {
  const body = md.replace(/^---\n[\s\S]*?\n---\n/, "");
  for (const block of body.split(/\n\s*\n/)) {
    const t = block.trim();
    if (t && !t.startsWith("#")) return t.replace(/\s*\n\s*/g, " ");
  }
  return "";
}

/** The page's description: `const DESCRIPTION = "..."` first, else the `description: "..."` of its metadata. */
export function pageDescription(src: string): string | null {
  const m = /const DESCRIPTION =\s*("(?:[^"\\]|\\.)*")/.exec(src) ?? /\bdescription:\s*("(?:[^"\\]|\\.)*")/.exec(src);
  return m ? (JSON.parse(m[1]) as string) : null;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
/** A description counts when it names Spooky (the homepage's always counts). */
const described = (d: string) => spookySentences(d).join(" ");

async function publicLines(): Promise<Line[]> {
  const lines: Line[] = [];

  // Scope: claims Spooky makes. Homepage h1 and lede; every public page's description (and OG, Twitter);
  // the llms.txt summary and its lines that name Spooky; and, in page bodies and agents.md, only
  // sentences that name Spooky (or start with It/We right after one). Third-party how-to prose is out.
  mocks.publicFeed.mockResolvedValue({ fixed: 0, loopClosed: 0, medianMinutes: 0, since: "2026-11-10T00:00:00.000Z", fixes: [], more: false, checkedAt: "2026-12-09T12:00:00.000Z" });
  lines.push({ where: "layout meta description", text: pageDescription(readFileSync(path.join(root, "src/app/layout.tsx"), "utf8")) ?? "" });
  lines.push({ where: "home meta description", text: text(homeMetadata.description) });
  lines.push({ where: "home og:description", text: text((homeMetadata.openGraph as { description?: unknown } | null)?.description) });
  lines.push({ where: "home twitter:description", text: text((homeMetadata.twitter as { description?: unknown } | null)?.description) });
  const html = renderToStaticMarkup(await Landing());
  for (const [where, re] of [
    ["home h1", /<h1[^>]*>([\s\S]*?)<\/h1>/],
    ["home hero-sub", /<p class="hero-sub">([\s\S]*?)<\/p>/],
  ] as const) {
    const m = re.exec(html);
    if (m) lines.push({ where, text: m[1] });
  }
  // The header chip: dynamic numbers are checked by shape ({n}), not by value.
  for (const c of LOOP_CHIP_CLAIMS) lines.push({ where: "home loop chip", text: c.text });

  // llms.txt: the summary line (the blockquote), plus every line that names Spooky (links stripped to their text).
  const llms = readFileSync(path.join(root, "src/app/llms.txt/route.ts"), "utf8");
  for (const m of llms.matchAll(/^> (.*)$/gm)) lines.push({ where: "llms.txt summary", text: m[1] });
  const body = /const BODY = `([\s\S]*?)`;/.exec(llms)?.[1] ?? "";
  for (const l of body.split("\n")) {
    if (l.startsWith("> ") || l.startsWith("#") || !/spooky/.test(norm(l))) continue;
    lines.push({ where: "llms.txt line", text: l.replace(/^- /, "").replace(/\\`/g, "") });
  }

  // agents.md: only sentences that name Spooky.
  const agents = readFileSync(path.join(root, "src/app/agents.md/route.ts"), "utf8");
  const agentsBody = /const BODY = `([\s\S]*?)`;/.exec(agents)?.[1] ?? "";
  // Prose only: tables and code blocks are reference, not claims.
  const prose = agentsBody.replace(/(?:\\`){3}[\s\S]*?(?:\\`){3}/g, "\n").split("\n").filter((l) => !l.startsWith("|") && !l.startsWith("#")).join("\n");
  for (const para of prose.split(/\n\s*\n/)) lines.push({ where: "agents.md", text: spookySentences(para.replace(/^[-#] ?/gm, "").replace(/\\`/g, "")).join(" ") });

  // Descriptions of every public page: page files, reference pages, docs, how pages.
  const pageFiles = readdirSync(path.join(root, "src/app"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith("page.tsx") && !/^(app|dev)[\\/]/.test(f))
    .sort();
  for (const f of pageFiles) {
    const d = pageDescription(readFileSync(path.join(root, "src/app", f), "utf8"));
    if (d) lines.push({ where: `/${path.dirname(f)} description`, text: described(d) });
  }
  for (const p of listReferencePages()) lines.push({ where: `/${p.slug} description`, text: described(p.description) });
  for (const p of DOCS_PAGES) lines.push({ where: `/docs/${p.slug} description`, text: described(p.description) });
  for (const p of HOW_PAGES) lines.push({ where: `/how/${p.slug} description`, text: described(p.description) });

  // Answer pages: only the sentences of the first paragraph that name Spooky.
  for (const file of readdirSync(path.join(root, "content")).filter((f) => f.endsWith(".md")).sort()) {
    const slug = file.replace(/\.md$/, "");
    lines.push({ where: `/${slug} first paragraph`, text: spookySentences(firstParagraph(readFileSync(path.join(root, "content", file), "utf8"))).join(" ") });
  }
  return lines.filter((l) => sentences(l.text).length > 0);
}

const allowed = loadClaims();
const facts = loadFacts();

describe("claims check (B22)", () => {
  it("covers the homepage, llms.txt and the answer pages", async () => {
    const lines = await publicLines();
    const where = new Set(lines.map((l) => l.where));
    for (const w of ["home h1", "home hero-sub", "home meta description", "llms.txt summary", "/fix-loop description"]) {
      expect(where.has(w), w).toBe(true);
    }
    expect(lines.length).toBeGreaterThan(40);
    if (process.env.CLAIMS_DUMP) writeFileSync(process.env.CLAIMS_DUMP, [...new Set(lines.flatMap((l) => rawSentences(l.text).map((s) => `${norm(s)}\t${s}\t${l.where}`)))].join("\n"));
  });

  it(`lists every public sentence (mode: ${mode})`, async () => {
    const misses = findMisses(await publicLines(), allowed, facts);
    for (const m of misses) console.log(missLine(m));
    if (mode === "enforce") expect(misses.map(missLine)).toEqual([]);
    else expect(Array.isArray(misses)).toBe(true);
  });

  it("every claims.txt phrase appears in facts.md", () => {
    const bad = [...allowed].filter(([, phrase]) => !facts.includes(phrase)).map(([s, p]) => `claims-check: phrase "${p}" for "${s}" is not in facts.md`);
    for (const b of bad) console.log(b);
    if (mode === "enforce") expect(bad).toEqual([]);
    else expect(Array.isArray(bad)).toBe(true);
  });

  it("in enforce mode a seeded bad sentence is a miss that would fail", () => {
    const bad: Line[] = [{ where: "seeded fixture", text: "Spooky Particles fixes every bug in under a second." }];
    const misses = findMisses(bad, allowed, facts);
    expect(misses).toHaveLength(1);
    expect(missLine(misses[0])).toBe('claims-check: unlisted sentence "spooky particles fixes every bug in under a second." in seeded fixture');
    // The same check enforce mode runs on the real lines.
    expect(() => expect(misses.map(missLine)).toEqual([])).toThrow();
  });

  it("a listed sentence whose phrase left the facts is a miss", () => {
    const listed = new Map([[norm("Spooky never merges."), "never merges a pull request"]]);
    expect(findMisses([{ where: "x", text: "Spooky never merges." }], listed, "other facts")).toMatchObject([{ reason: "phrase-not-in-facts" }]);
    expect(findMisses([{ where: "x", text: "Spooky never merges." }], listed, "it never merges a pull request.")).toEqual([]);
  });
});
