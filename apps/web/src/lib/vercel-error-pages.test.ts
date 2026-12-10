import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LegalPage } from "../app/terms/legal-page";
import VercelErrorGuides, { metadata } from "../app/vercel-errors/page";
import { PUBLIC_PAGES } from "../app/sitemap";
import { VERCEL_ERROR_PAGES } from "./vercel-error-pages";

const APP = path.join(__dirname, "..", "app");
/** The index page itself is not an answer page. */
const INDEX = "vercel-errors";
const slugs = VERCEL_ERROR_PAGES.map((p) => p.slug);

describe("answer-pages-coverage", () => {
  it("is the one list: at least 20 entries, and exactly the vercel-* routes on disk", () => {
    const routes = readdirSync(APP).filter((d) => d.startsWith("vercel-") && d !== INDEX).sort();
    expect(slugs.length).toBeGreaterThanOrEqual(20);
    expect([...slugs].sort()).toEqual(routes);
    for (const p of VERCEL_ERROR_PAGES) expect(p.label.length, p.slug).toBeLessThanOrEqual(24);
  });

  it("keeps every answer page in sitemap.xml", async () => {
    const reference = new Set((await import("./reference-pages")).listReferencePages().map((p) => `/${p.slug}`));
    const paths = new Set([...PUBLIC_PAGES.map((p) => p.path), ...reference]);
    for (const slug of slugs) expect(paths.has(`/${slug}`), slug).toBe(true);
    expect(paths.has(`/${INDEX}`)).toBe(true);
  });

  it("keeps every answer page, and the index, in llms.txt", () => {
    const llms = readFileSync(path.join(APP, "llms.txt", "route.ts"), "utf8");
    for (const slug of [...slugs, INDEX]) expect(llms, slug).toContain(`spookyparticles.com/${slug})`);
  });

  it("links every answer page from the index", () => {
    const html = renderToStaticMarkup(createElement(VercelErrorGuides));
    for (const slug of slugs) expect(html, slug).toContain(`href="/${slug}"`);
  });
});

describe("answer pages link back to the index", () => {
  it("renders a Vercel error guides link in the shared shell", () => {
    const html = renderToStaticMarkup(createElement(LegalPage, { markdown: "# Title\n\nBody." }));
    expect(html).toContain('href="/vercel-errors"');
    expect(html).toContain("Vercel error guides");
  });

  it("builds every answer page on that shell", () => {
    for (const slug of slugs) {
      const src = readFileSync(path.join(APP, slug, "page.tsx"), "utf8");
      expect(/LegalPage|ReferencePage/.test(src), slug).toBe(true);
    }
  });
});

describe("vercel-errors-index-seo", () => {
  it("has a canonical, a plain title and a description in range", () => {
    expect(metadata.alternates?.canonical).toBe("/vercel-errors");
    expect(metadata.title).toBe("Vercel error guides");
    const d = String(metadata.description);
    expect(d.length).toBeGreaterThanOrEqual(70);
    expect(d.length).toBeLessThanOrEqual(170);
    expect(/[–—]/.test(d)).toBe(false);
  });

  it("has exactly one h1", () => {
    const html = renderToStaticMarkup(createElement(VercelErrorGuides));
    expect(html.match(/<h1[ >]/g)).toHaveLength(1);
  });
});
