/**
 * T3b: the skip-guard figure on /ai-agent-skipped-tests. Its words are one saved real run (content/figures/skip-guard-run.json).
 * Pre-mortem: text drifts from the fixture; an annotation nobody's guard printed; the Install anchor misses; a dash or a
 * banned word slips in. The anchor landing in a browser, and overflow at 390 and 312, are in e2e/answer-figure.spec.ts.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
vi.mock("@/app/docs/code-block", () => ({ CodeBlock: ({ text }: { text: string }) => createElement("pre", null, text) }));
vi.mock("@/components/site-header", () => ({ LEGAL_LINKS: [], SiteHeader: () => null }));
vi.mock("@/components/brand", () => ({ Footer: () => null }));

import { SkipGuardFigure, SKIP_GUARD_LABEL } from "./skip-guard-figure";
import run from "../../../content/figures/skip-guard-run.json";
import Page from "../ai-agent-skipped-tests/page";

const web = process.cwd();
const guard = path.join(web, "../../packages/test-guard/guard.mjs");
const md = readFileSync(path.join(web, "content/ai-agent-skipped-tests.md"), "utf8");

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
// <wbr> (a break chance after "/") and the no-wrap span around ":<line>" add no words.
const text = (html: string) => decode(html.replace(/<!--.*?-->/g, "").replace(/<wbr\s*\/?>/g, "").replace(/<span data-line="[^"]*" class="[^"]*">(:\d+)<\/span>/g, "$1").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const figureHtml = renderToStaticMarkup(createElement(SkipGuardFigure));

describe("the figure's text equals the saved run", () => {
  it("shows the label, the date, the diff, the annotation and the summary row, in that order", () => {
    const { diff, annotation, summary } = run;
    const expected = [
      SKIP_GUARD_LABEL, run.dateLabel,
      diff.file, "-", diff.removed.text, "+", diff.added.text,
      annotation.title, `${annotation.path}:${annotation.line}`, annotation.message,
      summary.heading, summary.result,
      summary.row.kind, summary.row.file, String(summary.row.line), summary.row.detail,
    ].join(" ").replace(/\s+/g, " ").trim();
    expect(text(figureHtml)).toBe(expected);
  });
  it("links nothing while the run's repo is private, and gives only the date", () => {
    expect(run.repoVisibility).toBe("private");
    expect(figureHtml).not.toContain("<a ");
    expect(figureHtml).not.toContain("href=");
    expect(text(figureHtml)).not.toContain(String(run.runId));
  });
  it("sits under the intro on the page, once, with the Install link, and without printing the front matter", () => {
    const html = renderToStaticMarkup(createElement(Page)).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    expect(html.match(/<figure/g)).toHaveLength(1);
    expect(html.indexOf("fails the check when the tests that judge it get weaker")).toBeLessThan(html.indexOf("<figure"));
    expect(html.indexOf("<figure")).toBeLessThan(html.indexOf("How can an agent"));
    expect(html).toContain(SKIP_GUARD_LABEL);
    expect(html).not.toContain("figure: skip-guard");
  });
});

describe("the fixture is real, not invented", () => {
  it("is a run of our own test-guard workflow, with ids that fit together", () => {
    expect(run.runUrl.endsWith(`/${run.repo}/actions/runs/${run.runId}`)).toBe(true);
    expect(run.headSha).toMatch(/^[0-9a-f]{40}$/);
    expect(run.baseSha).toMatch(/^[0-9a-f]{40}$/);
    expect(run.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(run.diff.removed.line).toBe(run.diff.added.line);
    expect(run.annotation.line).toBe(run.diff.added.line);
    expect(run.annotation.path).toBe(run.diff.file);
    expect(run.annotation.message).toBe(`${run.annotation.title}: ${run.summary.row.detail}`);
  });
  it("matches what guard.mjs prints for the same change (an annotation and a row the guard cannot print would fail)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "t3b-"));
    const sh = (...a: string[]) => {
      const r = spawnSync("git", a, { cwd: dir, encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
      return r.stdout.trim();
    };
    sh("init", "-q");
    sh("config", "user.email", "t@example.com");
    sh("config", "user.name", "t");
    const file = path.join(dir, run.diff.file);
    mkdirSync(path.dirname(file), { recursive: true });
    const lines = Array.from({ length: run.diff.added.line - 1 }, (_, i) => (i === 0 ? 'import { it } from "vitest";' : ""));
    writeFileSync(file, [...lines, run.diff.removed.text, "});", ""].join("\n"));
    sh("add", "-A");
    sh("commit", "-q", "-m", "base");
    const base = sh("rev-parse", "HEAD");
    writeFileSync(file, [...lines, run.diff.added.text, "});", ""].join("\n"));
    sh("commit", "-q", "-am", "head");
    const head = sh("rev-parse", "HEAD");
    const ev = path.join(dir, "event.json");
    writeFileSync(ev, JSON.stringify({ pull_request: { body: "", base: { sha: base }, head: { sha: head } } }));
    const r = spawnSync("node", [guard], { cwd: dir, encoding: "utf8", env: { ...process.env, GITHUB_EVENT_PATH: ev, GITHUB_STEP_SUMMARY: "" } });
    expect(r.status).toBe(1);
    const a = run.annotation;
    expect(r.stdout).toContain(`::error file=${a.path},line=${a.line},title=${a.title}::${a.message}`);
    const s = run.summary;
    expect(r.stdout).toContain(`## ${s.heading}`);
    expect(r.stdout).toContain(s.result);
    expect(r.stdout).toContain(`| ${s.row.kind} | \`${s.row.file}\` | ${s.row.line} | ${s.row.detail} |`);
  });
});

describe("the Install anchor and the page words", () => {
  it("links #install under the intro and the id sits on the snippet's heading, once", () => {
    expect(md).toMatch(/\n\[Install\]\(#install\)\n/);
    expect(md.match(/\{#install\}/g)).toHaveLength(1);
    const html = renderToStaticMarkup(createElement(Page));
    expect(html.match(/href="#install"/g)).toHaveLength(1);
    expect(html.match(/id="install"/g)).toHaveLength(1);
    const at = html.indexOf('id="install"');
    expect(html.slice(at, at + 400)).toContain("How do I add the test guard?");
    expect(html.slice(at)).toContain("uses: banana-intelligence-dot-ai/");
    expect(html).not.toContain("{#install}");
  });
  it("has no em or en dashes and none of the banned words, in the figure or the page", () => {
    const all = `${figureHtml}\n${renderToStaticMarkup(createElement(Page))}`.replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    expect(all).not.toMatch(/[–—]/);
    expect(text(figureHtml)).not.toMatch(/self-healing|fixes itself|24\/7|\b(first|only|acquire\w*)\b/i);
  });
});
