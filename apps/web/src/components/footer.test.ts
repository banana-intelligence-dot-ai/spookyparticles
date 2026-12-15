import { existsSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppFooter } from "./app-footer";
import { Footer } from "./brand";

const APP_DIR = join(__dirname, "..", "app");
const STREET = "131 Continental Dr, Suite 305, Newark, DE 19713, US";

function hrefs(html: string): string[] {
  return [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
}

/** A path like /privacy resolves when src/app has a page or route file for it (route groups ignored). */
function resolves(path: string): boolean {
  const dir = join(APP_DIR, ...path.split("?")[0].split("/").filter(Boolean));
  return ["page.tsx", "page.ts", "route.ts", "route.tsx"].some((f) => existsSync(join(dir, f)));
}

describe("the site footer", () => {
  it("links only to internal pages that exist, and includes Privacy, Terms and Security", () => {
    const rendered = hrefs(renderToStaticMarkup(createElement(Footer))).filter((h) => h.startsWith("/"));
    const internal = new Set(["/privacy", "/terms", "/.well-known/security.txt", ...rendered]);
    for (const h of internal) expect(resolves(h), `${h} has no page or route file`).toBe(true);
    expect(rendered).toEqual(expect.arrayContaining(["/privacy", "/terms", "/.well-known/security.txt"]));
  });

  it("server-renders the studio line: links, copyright, street address and a mailto link", () => {
    const html = renderToStaticMarkup(createElement(Footer));
    for (const label of [">Privacy<", ">Terms<", ">Security<"]) expect(html).toContain(label);
    expect(html).toContain("© 2026 Banana Intelligence, LLC");
    expect(html).toContain(STREET);
    expect(html).toContain('href="mailto:hello@spookyparticles.com"');
    expect(hrefs(html)).toContain("https://bananaintelligence.ai/?ct=spookyparticles");
    for (const site of ["daystartai.app", "myhappenings.com", "artifactnews.ai", "louietheemail.com", "plainballot.com"]) {
      expect(hrefs(html)).toContain(`https://${site}/?ct=spookyparticles`);
    }
    expect(html).not.toMatch(/[–—]/);
  });
});

describe("the in-app footer", () => {
  const html = renderToStaticMarkup(createElement(AppFooter, { email: "a@b.co", onSignOut: () => {} }));

  it("has exactly the three legal links and no marketing links", () => {
    expect(hrefs(html)).toEqual(["/privacy", "/terms", "/.well-known/security.txt"]);
    expect(html).not.toMatch(/x\.com|github\.com|skills|Banana Intelligence/);
  });

  it("is one account row (email, then a Sign out button) and one legal row", () => {
    expect(html).toContain(">a@b.co<");
    expect(html).toMatch(/<button[^>]*min-h-11[^>]*>Sign out<\/button>/);
    expect(html.match(/<nav /g)).toHaveLength(1);
  });
});
