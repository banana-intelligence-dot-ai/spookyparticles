// Deploy gate: run seolint on the prerendered pages and fail if it scanned none.
// seolint passes silently on an empty folder and never prints how many pages it read,
// so a gate that finds no HTML looks the same as a gate that found clean HTML.
// This wrapper uses seolint's API, counts the pages it linted, prints the count, and exits 1 on too few.
//
// Where the HTML lives depends on the build. A plain `next build` writes it to .next/server/app/*.html.
// On Vercel the Next adapter is on (NEXT_ENABLE_ADAPTER=1) and Next writes it to
// .next/server/route-cache/APP_PAGE/<hash>/$/<route>.html instead, one hash folder per route,
// and leaves .next/server/app without any .html. We copy those pages into one folder laid out like
// the site (route.html), so seolint's ignore list, URLs and link checks see real routes.
//
// Pages also link to routes that are not pages (/api/..., /agents.md). seolint's site.link.exists needs a file
// for each linked path, and a classic build has none for route handlers either (it fails the same way when a
// page links one). So for every route in .next/app-path-routes-manifest.json, which both builds write, the gate
// adds an empty stub file in an extra input folder. The rule stays on and /api/ is not ignored; a link to a
// path that is in no manifest still fails.
//
// Usage: node scripts/seolint-gate.mjs [dotNextDir]   (default: .next under apps/web, whatever the cwd)
// Env:   SEOLINT_GATE_MIN_PAGES  fewest pages that count as a real scan (default 20)
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "seolint";
import { plugin, resolve as resolveConfig } from "seolint/config";

const MIN_PAGES = Number(process.env.SEOLINT_GATE_MIN_PAGES ?? 20); // the site has 100+ prerendered pages
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nextDir = resolve(webRoot, process.argv[2] ?? ".next");

function fail(msg) {
  console.error(`seolint-gate: FAIL ${msg}`);
  process.exit(1);
}

/** Every file under dir, as paths relative to dir. */
function walk(dir) {
  const out = [];
  const queue = [dir];
  for (const d of queue) {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) queue.push(join(d, e.name));
      else out.push(relative(dir, join(d, e.name)));
    }
  }
  return out;
}

if (!existsSync(nextDir)) fail(`${nextDir} does not exist (did next build run?)`);

// Find the pages: the classic folder, or the adapter's route cache. Returns the folder to lint.
const appDir = join(nextDir, "server", "app");
const cacheDir = join(nextDir, "server", "route-cache", "APP_PAGE");
let pagesDir = appDir;
let staging;
const hasHtml = (dir) => existsSync(dir) && walk(dir).some((f) => f.endsWith(".html"));
if (!hasHtml(appDir) && existsSync(cacheDir)) {
  staging = mkdtempSync(join(tmpdir(), "seolint-gate-"));
  pagesDir = staging;
  for (const hash of readdirSync(cacheDir)) {
    const root = join(cacheDir, hash, "$");
    if (!existsSync(root)) continue;
    for (const f of walk(root).filter((p) => p.endsWith(".html"))) {
      const dest = join(staging, f);
      if (existsSync(dest)) continue;
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(root, f), dest);
    }
  }
}
if (!existsSync(pagesDir)) fail(`${pagesDir} does not exist (did next build run?)`);

// One empty file per static route that has no file in the pages folder yet. A route that is also a folder of
// other routes (/api/a and /api/a/b) cannot be a file in the same tree, so stubs spread over as many
// folders as needed. Dynamic routes ([slug]) are skipped: a link names a real path, not a template.
const stubBase = mkdtempSync(join(tmpdir(), "seolint-gate-stubs-"));
const stubRoots = [];
const manifest = join(nextDir, "app-path-routes-manifest.json");
if (existsSync(manifest)) {
  const isFile = (f) => existsSync(f) && statSync(f).isFile();
  const isDir = (f) => existsSync(f) && statSync(f).isDirectory();
  const covered = (r) => [r, `${r}/index.html`, `${r}.html`].some((c) => isFile(join(pagesDir, c)));
  const fits = (root, r) => {
    if (isDir(join(root, r))) return false;
    for (let d = dirname(join(root, r)); d.length > root.length; d = dirname(d)) if (isFile(d)) return false;
    return true;
  };
  const routes = [...new Set(Object.values(JSON.parse(readFileSync(manifest, "utf8"))))].filter((r) => r !== "/" && !r.includes("["));
  for (const r of routes.sort()) {
    if (covered(r)) continue;
    let root = stubRoots.find((x) => fits(x, r));
    if (!root) {
      root = join(stubBase, String(stubRoots.length));
      mkdirSync(root);
      stubRoots.push(root);
    }
    mkdirSync(dirname(join(root, r)), { recursive: true });
    writeFileSync(join(root, r), "");
  }
}

// Counts the pages seolint lints, after its own ignore list is applied.
let scanned = 0;
const counter = plugin({
  name: "seolint-gate-count",
  rules: {},
  run: () => true,
  finish: (_ctx, pages) => {
    scanned = pages.length;
  },
});

const config = await resolveConfig({ cwd: webRoot, inputs: [pagesDir, ...stubRoots] });
config.plugins = [...(config.plugins ?? []), counter];

let report;
try {
  report = await run(config, { cwd: webRoot });
} catch (e) {
  fail(`seolint crashed: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
} finally {
  if (staging) rmSync(staging, { recursive: true, force: true });
  rmSync(stubBase, { recursive: true, force: true });
}

let errors = 0;
let warnings = 0;
for (const [file, messages] of Object.entries(report)) {
  for (const m of messages) {
    const isError = m.severity === "error";
    if (isError) errors++;
    else warnings++;
    const pos = m.line ? `${m.line}:${m.col}` : "";
    console.log(`${isError ? "ERROR" : "warn "} ${relative(pagesDir, file).split(sep).join("/")} ${pos} ${m.message} (${m.rule})`);
  }
}

console.log(`seolint-gate: scanned ${scanned} pages (${pagesDir === appDir ? "server/app" : "route-cache"}): ${errors} errors, ${warnings} warnings`);
if (scanned < MIN_PAGES) fail(`scanned ${scanned} pages (expected at least ${MIN_PAGES}); the gate is not looking at the real pages`);
if (errors > 0) fail(`${errors} errors`);
