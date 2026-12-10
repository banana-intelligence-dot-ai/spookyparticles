import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// Regression for #66: the gate scanned 0 pages on Vercel because the Next adapter writes the HTML to
// .next/server/route-cache/APP_PAGE/<hash>/$/ instead of .next/server/app. The fixtures live in the
// OS temp dir, which has no .git, like Vercel's checkout.
const script = join(dirname(fileURLToPath(import.meta.url)), "seolint-gate.mjs");
const page = (path: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${path} page title</title>` +
  `<meta name="description" content="A page for ${path} used by the seolint gate test."></head>` +
  `<body><h1>${path}</h1></body></html>`;

const dirs: string[] = [];
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "seolint-gate-test-"));
  dirs.push(root);
  const next = join(root, ".next");
  mkdirSync(next);
  for (const [rel, html] of Object.entries(files)) {
    mkdirSync(dirname(join(next, rel)), { recursive: true });
    writeFileSync(join(next, rel), html);
  }
  return next;
}
function gate(next: string) {
  const r = spawnSync("node", [script, next], { encoding: "utf8", env: { ...process.env, SEOLINT_GATE_MIN_PAGES: "2" } });
  return { code: r.status, out: r.stdout + r.stderr };
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("seolint gate", () => {
  it("counts pages in the classic server/app layout", () => {
    const next = fixture({ "server/app/index.html": page("a"), "server/app/b.html": page("b") });
    expect(gate(next).out).toMatch(/scanned 2 pages \(server\/app\)/);
  });

  it("counts pages in the Vercel adapter layout (route-cache, one hash folder per route)", () => {
    const next = fixture({
      "server/route-cache/APP_PAGE/aaa/$/index.html": page("a"),
      "server/route-cache/APP_PAGE/bbb/$/docs/b.html": page("b"),
      "server/app/b": "", // the classic folder exists but holds no html, as on Vercel
    });
    expect(gate(next).out).toMatch(/scanned 2 pages \(route-cache\)/);
  });

  // #67 failed on Vercel: pages link to route handlers, which are not HTML, so site.link.exists flagged them.
  describe.each([
    ["classic", (html: string) => ({ "server/app/index.html": html, "server/app/b.html": page("b") })],
    ["adapter", (html: string) => ({ "server/route-cache/APP_PAGE/aaa/$/index.html": html, "server/route-cache/APP_PAGE/bbb/$/b.html": page("b") })],
  ])("links to routes (%s layout)", (_name, files) => {
    const manifest = JSON.stringify({
      "/index/page": "/",
      "/api/connect/vercel/route": "/api/connect/vercel", // a route that is also a folder of another route
      "/api/connect/vercel/start/route": "/api/connect/vercel/start",
      "/agents.md/route": "/agents.md",
    });
    const withLinks = (...hrefs: string[]) => page("a").replace("</body>", hrefs.map((h) => `<a href="${h}">link text</a>`).join("") + "</body>");

    it("passes a link to an API route in the manifest, and still fails a link to a missing path", () => {
      const next = fixture({ ...files(withLinks("/api/connect/vercel/start", "/api/connect/vercel", "/agents.md", "/nope")), "app-path-routes-manifest.json": manifest });
      const out = gate(next).out;
      expect(out).toMatch(/Must point to a file that exists, not \/nope/);
      expect(out).not.toMatch(/not \/api\/connect\/vercel/);
      expect(out).not.toMatch(/not \/agents\.md/);
    });

    it("without the manifest the API link is flagged (the stubs are what fix it)", () => {
      const next = fixture(files(withLinks("/api/connect/vercel/start")));
      expect(gate(next).out).toMatch(/not \/api\/connect\/vercel\/start/);
    });
  });

  it("fails when it scans 0 pages", () => {
    const next = fixture({ "server/app/_not-found.txt": "x" });
    const r = gate(next);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/scanned 0 pages/);
  });

  it("fails when the build folder is missing", () => {
    expect(gate(join(tmpdir(), "seolint-gate-nope")).code).toBe(1);
  });
});
