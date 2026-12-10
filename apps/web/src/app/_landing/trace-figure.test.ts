/**
 * T3: the answer pages' missed-run figure. One drawing, shared with the homepage trace; plain HTML text; server only.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { splitAnswer } from "@/lib/answer-figure";
import { LegalDocument } from "@/lib/legal-markdown";
import { MISSED_RUN_CAPTION, MISSED_RUN_LABEL, MissedRunTrace } from "./trace-figure";
import { Trace } from "./trace";

const web = process.cwd();
const src = path.join(web, "src");
const read = (p: string) => readFileSync(p, "utf8");

function walk(dir: string, out: string[] = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Local imports of a file, resolved to a path on disk. */
function localImports(file: string): string[] {
  const out: string[] = [];
  for (const m of read(file).matchAll(/from\s+"((?:\.{1,2}\/|@\/)[^"]+)"/g)) {
    const base = m[1].startsWith("@/") ? path.join(src, m[1].slice(2)) : path.resolve(path.dirname(file), m[1]);
    const hit = [`${base}.tsx`, `${base}.ts`, path.join(base, "index.tsx"), path.join(base, "index.ts")].find((c) => {
      try { return statSync(c).isFile(); } catch { return false; }
    });
    if (hit) out.push(hit);
  }
  return out;
}
function reachable(entry: string) {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const f = stack.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    stack.push(...localImports(f));
  }
  return [...seen];
}
const isClient = (f: string) => /^\s*["']use client["']/.test(read(f));

describe("one drawing", () => {
  const MARK = /\btrace-(line|wash|tick|stem|dot|mark|note)(?![\w-])/;

  it("defines the trace's marks in exactly one file", () => {
    const defining = walk(src).filter((f) => f.endsWith(".tsx") && MARK.test(read(f)));
    expect(defining.map((f) => path.relative(src, f))).toEqual(["app/_landing/trace-figure.tsx"]);
  });

  it("is imported by both the homepage trace and the answer figure path", () => {
    expect(localImports(path.join(src, "app/_landing/trace.tsx"))).toContain(path.join(src, "app/_landing/trace-figure.tsx"));
    expect(localImports(path.join(src, "lib/answer-figure.tsx"))).toContain(path.join(src, "app/_landing/trace-figure.tsx"));
  });

  it("draws the figure with the same classes the homepage uses", () => {
    const html = renderToStaticMarkup(createElement(MissedRunTrace));
    const home = renderToStaticMarkup(createElement(Trace));
    for (const cls of ["trace-axis", "trace-line trace-grey", "trace-line trace-red", "trace-wash", "trace-tick", "trace-mark", "trace-stem", "trace-dot", "trace-note", "trace-title", "trace-meta"]) {
      expect(html, cls).toContain(cls);
      expect(home, cls).toContain(cls);
    }
  });
});

describe("the missed-run figure", () => {
  const html = renderToStaticMarkup(createElement(MissedRunTrace));

  it("is labelled Example, visibly and to a screen reader, and names the missing run", () => {
    expect(html).toContain(">Example: a missed run<");
    expect(MISSED_RUN_LABEL).toMatch(/^Example, not our incident/);
    expect(MISSED_RUN_LABEL).toContain("misses its 09:45 run");
    expect(html).toContain(`aria-label="${MISSED_RUN_LABEL}"`);
    expect(MISSED_RUN_CAPTION).toContain("The 09:45 run is missing");
    expect(html).toContain(`<figcaption class="trace-figure-caption">${MISSED_RUN_CAPTION}</figcaption>`);
  });

  it("puts every word in HTML text, never in SVG", () => {
    expect(html).not.toMatch(/<svg|<text|<img/);
    for (const words of ["Missed run", "Alert to you and your agent", "grace 10 min", "09:45", "09:55"]) expect(html, words).toContain(words);
  });

  it("is static: no network call, no hidden content, no client code", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    renderToStaticMarkup(createElement(MissedRunTrace));
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    expect(html).not.toContain("trace-dyn");
    expect(html).not.toContain("<script");
  });

  it("keeps the house copy rules", () => {
    const text = html.replace(/<[^>]+>/g, " ");
    expect(text).not.toMatch(/[–—]/);
    expect(text).not.toMatch(/self-healing|fixes itself|24\/7|acquire/i);
    expect(text).not.toMatch(/\b(first|only)\b/i);
  });
});

describe("no client JS on the content page", () => {
  it("the figure's modules and the answer page route are server code", () => {
    for (const entry of ["app/_landing/trace-figure.tsx", "lib/answer-figure.tsx", "app/vercel-cron-job-not-running/page.tsx"]) {
      expect(isClient(path.join(src, entry)), entry).toBe(false);
    }
    // Nothing the figure pulls in is a client component.
    for (const f of reachable(path.join(src, "lib/answer-figure.tsx"))) expect(isClient(f), f).toBe(false);
    // And the answer page reaches no file from the homepage's client trace.
    const page = reachable(path.join(src, "app/vercel-cron-job-not-running/page.tsx"));
    expect(page).not.toContain(path.join(src, "app/_landing/trace.tsx"));
  });
});

describe("answer front matter", () => {
  it("reads figure: missed-run and strips it", () => {
    const { markdown, figure } = splitAnswer("---\nfigure: missed-run\n---\n# T\n\nIntro.\n");
    expect(markdown).toBe("# T\n\nIntro.\n");
    expect(figure).not.toBeNull();
  });
  it("fails loudly on a typo", () => {
    expect(() => splitAnswer("---\nfigure: nope\n---\n# T\n")).toThrow(/figure must be one of/);
    expect(() => splitAnswer("---\nfigur: missed-run\n---\n# T\n")).toThrow(/unknown line/);
  });
  it("sets the figure on /vercel-cron-job-not-running under the intro", () => {
    const md = read(path.join(web, "content/vercel-cron-job-not-running.md"));
    const { markdown, figure } = splitAnswer(md);
    expect(figure).not.toBeNull();
    const html = renderToStaticMarkup(createElement(LegalDocument, { markdown: md }));
    expect(markdown).not.toMatch(/^---/);
    expect(html.indexOf("A Vercel cron job that doesn")).toBeLessThan(html.indexOf("trace-figure"));
    expect(html.indexOf("trace-figure")).toBeLessThan(html.indexOf("Why is my Vercel cron job not running?"));
  });
  it("any page may set a figure, and front matter never prints as text on any of them", () => {
    // The answer pages: content/*.md, each rendered raw by LegalPage. (Reference pages read their own front matter first.)
    const files = (dir: string): string[] => readdirSync(dir).filter((n) => n.endsWith(".md")).map((n) => path.join(dir, n));
    let withMatter = 0;
    for (const f of files(path.join(web, "content"))) {
      const raw = read(f);
      const html = renderToStaticMarkup(createElement(LegalDocument, { markdown: raw }));
      if (/^---\n/.test(raw)) {
        withMatter += 1;
        expect(html, f).toContain("<figure"); // any registered figure kind (trace, skip-guard)
      }
      // The front matter's own words never reach the page, whichever page it is on.
      expect(html, f).not.toMatch(/figure: [a-z-]+/);
      expect(html.replace(/<[^>]+>/g, " "), f).not.toMatch(/(^|\s)---(\s|$)/);
    }
    expect(withMatter).toBeGreaterThanOrEqual(3);
  });
});

describe("pages without a figure render unchanged", () => {
  it("passes the Markdown through and renders the same document as before", () => {
    const md = read(path.join(web, "content/github-actions-schedule-not-running.md"));
    const split = splitAnswer(md);
    expect(split.markdown).toBe(md);
    expect(split.figure).toBeNull();
    expect(renderToStaticMarkup(createElement(LegalDocument, { markdown: split.markdown, afterIntro: split.figure }))).toMatchSnapshot();
  });
});

describe("the homepage trace markup", () => {
  it("is the same markup it drew before the drawing moved to trace-figure.tsx", () => {
    expect(renderToStaticMarkup(createElement(Trace))).toMatchSnapshot();
  });
});
