// Product Hunt kit renderer: one command renders every gallery slide and the thumbnail from the LIVE site.
//
//   node scripts/ph-kit/render.mjs --out <dir> [--config scripts/ph-kit/slides.json] [--site https://spookyparticles.com]
//
// Run it on the Agent Mac (a headless browser never starts from a session's own shell), the night before launch.
// Config: scripts/ph-kit/slides.json (id, source, caption, output name per slide). Pure checks: checks.mjs.
//
// Outside calls, all unauthenticated GETs: pages and /agents.md and the public fixes feed on the site, and the public
// npx scan (npm and GitHub). No sign-in, no keys, no posting. A slide that needs a signed-in account carries
// "status" in the config and is reported as skipped with its reason.
//
// Output: ph-N-*.png (1270x760, caption drawn under the capture), thumbnail.png (240x240), manifest.json.
// Exits 1 when a self-check fails; the results are in manifest.json under "checks".
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  MIN_THUMB_TEXT_PX, SLIDE_SIZE, THUMB_SIZE, captionTruthProblems, claimProblems, configProblems, thumbReadoutProblems, countProblems, extractAgents, logoProblems, pngSize, sizeProblems,
  slideTextProblems, stamps, stripCounts,
} from "./checks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const outDir = resolve(arg("out", ""));
if (!arg("out", "")) {
  console.error("usage: node scripts/ph-kit/render.mjs --out <dir> [--config <file>] [--site <url>]");
  process.exit(2);
}
const cfg = JSON.parse(readFileSync(resolve(arg("config", join(here, "slides.json"))), "utf8"));
const site = arg("site", cfg.site).replace(/\/$/, "");
const { canvas, viewport } = cfg;
const stageH = canvas.height - canvas.captionHeight;
mkdirSync(outDir, { recursive: true });

const checks = [];
const check = (id, name, problems) => {
  const ok = problems.length === 0;
  checks.push({ id, check: name, ok, ...(ok ? {} : { problems }) });
  console.log(`${ok ? "pass" : "FAIL"}  ${id}  ${name}${ok ? "" : `: ${problems.join("; ")}`}`);
};

const cfgProblems = configProblems(cfg);
check("config", "config shape and captions (no dashes, no banned words, 8 words or fewer)", cfgProblems);
if (cfgProblems.length) finish([], null, 1);

const feedUrl = `${site}${cfg.feed}`;
async function readFeed() {
  const r = await fetch(feedUrl, { headers: { accept: "application/json" }, cache: "no-store" });
  if (!r.ok) throw new Error(`feed ${r.status}`);
  const j = await r.json();
  return { fixed: j.fixed, loopClosed: j.loopClosed, medianMinutes: j.medianMinutes, since: j.since, checkedAt: j.checkedAt };
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");

const browser = await chromium.launch();
const results = [];
let fonts = null;

/** Compose page: the live site's own CSS and fonts, no scripts, body replaced by the slide. */
const compose = await browser.newPage({ viewport: { width: canvas.width, height: canvas.height }, deviceScaleFactor: 1, colorScheme: "dark" });
await compose.route("**/*", (route) => (route.request().resourceType() === "script" ? route.abort() : route.continue()));
await compose.goto(`${site}/`, { waitUntil: "networkidle" });

/** Draw one slide or thumbnail from an html body and return the PNG and the text checks. */
async function draw(width, height, bodyHtml) {
  await compose.setViewportSize({ width, height });
  const result = await compose.evaluate(async ({ bodyHtml, bg, width, height, sans, mono }) => {
    const style = `html,body{margin:0;padding:0;width:${width}px;height:${height}px;overflow:hidden;background:${bg}!important;color:#e6e8eb}
      body{font-family:${sans}}.mono{font-family:${mono}}
      #ph{position:relative;width:${width}px;height:${height}px;background:${bg};display:flex;flex-direction:column}
      #ph .stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;overflow:hidden}
      #ph .cap{height:var(--cap);display:flex;align-items:center;justify-content:center;border-top:1px solid #23262b;font-family:${sans};font-size:26px;font-weight:500;letter-spacing:-0.01em;color:#e6e8eb}
      #ph .text{box-sizing:border-box;width:100%;height:100%;padding:36px 44px;overflow:hidden;font-family:${mono};font-size:21px;line-height:1.5;color:#d7dae0}
      #ph pre{margin:0;font:inherit;white-space:pre-wrap;word-break:break-word}
      #ph .prompt{color:#7ee0a0}#ph .dim{color:#8b909a}
      #ph h1{font-family:${sans};font-size:44px;line-height:1.1;margin:0 0 18px;font-weight:600;letter-spacing:-0.02em;color:#f2f3f5}
      #ph p.lede{font-family:${sans};font-size:23px;line-height:1.45;margin:0 0 26px;color:#c9cdd3}
      #ph h2{font-family:${mono};font-size:20px;margin:0 0 10px;font-weight:600;color:#f2f3f5}
      #ph table{border-collapse:collapse;width:100%;font-size:17px;line-height:1.4}
      #ph th{text-align:left;font-weight:600;color:#8b909a;padding:8px 14px 8px 0;border-bottom:1px solid #23262b}
      #ph td{vertical-align:top;padding:10px 14px 10px 0;border-bottom:1px solid #1a1c20;font-family:${sans};color:#d7dae0}
      #ph td code,#ph th code{font-family:${mono};font-size:15px;color:#9fe3b6}`;
    document.head.insertAdjacentHTML("beforeend", `<style id="ph-style">${style}</style>`);
    document.body.removeAttribute("class");
    document.body.removeAttribute("style");
    document.body.innerHTML = bodyHtml;
    document.querySelector("#ph").style.setProperty("--cap", "0px");
    const cap = document.querySelector("#ph .cap");
    if (cap) document.querySelector("#ph").style.setProperty("--cap", `${cap.dataset.h}px`);
    await document.fonts.load(`600 40px ${sans}`);
    await document.fonts.load(`500 26px ${sans}`);
    await document.fonts.load(`400 20px ${sans}`);
    await document.fonts.load(`400 20px ${mono}`);
    await document.fonts.ready;
    for (const img of document.querySelectorAll("img")) await img.decode();
    const text = document.querySelector("#ph .text");
    const overflow = text ? text.scrollHeight > text.clientHeight + 1 : false;
    const texts = [...document.querySelectorAll("#ph *")].map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ")).filter((t) => t.trim());
    const fontsOk = document.fonts.check(`500 26px ${sans}`) && document.fonts.check(`400 20px ${mono}`);
    return { overflow, texts, fontsOk };
  }, { bodyHtml, bg: canvas.background, width, height, sans: fonts.sans, mono: fonts.mono });
  const png = await compose.screenshot({ type: "png" });
  return { png, ...result };
}

// Fonts: the site's own Geist and Geist Mono, read from the live homepage.
fonts = await compose.evaluate(() => ({
  sans: getComputedStyle(document.body).fontFamily,
  mono: getComputedStyle(document.querySelector(".trace-meta, .fix-clock, code") ?? document.body).fontFamily,
}));

const captionHtml = (caption) => `<div class="cap" data-h="${canvas.captionHeight}">${esc(caption)}</div>`;

/**
 * Capture a region of a live page at 3x. The region is the element's box, or (with `crop`) the union of the DOM rects of
 * the listed selectors plus padding: nothing is a fixed pixel. A selector ending in "::text" uses the rect of its text.
 * Optional: `viewport` (override the width), `css` (injected before the crop, e.g. a bigger readout), `captionAlign`
 * (start the source line at the red dot), `measure` (a selector whose box height is returned).
 */
async function captureElement(s) {
  const page = await browser.newPage({ viewport: { ...viewport, ...(s.viewport ?? {}) }, deviceScaleFactor: 3, colorScheme: "dark" });
  try {
    await page.goto(`${site}${s.url}`, { waitUntil: "networkidle" });
    const logo = await page.evaluate(() => {
      const a = document.querySelector('header a[href="/"]');
      return { text: a ? [...a.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("") : null, hasDot: !!a?.querySelector("span[aria-hidden]") };
    });
    const el = page.locator(s.selector).first();
    await el.scrollIntoViewIfNeeded();
    if (s.waitFor) await page.waitForSelector(s.waitFor, { timeout: 20000 });
    await page.mouse.move(2, 2);
    if (s.css) await page.addStyleTag({ content: s.css });
    if (s.captionAlign) {
      await page.evaluate(() => {
        const fig = document.querySelector("figure.trace");
        const red = fig.querySelector(".trace-wide .trace-dot.red").getBoundingClientRect();
        const green = fig.querySelector(".trace-wide .trace-dot.green").getBoundingClientRect();
        const cap = fig.querySelector("figcaption");
        const f = fig.getBoundingClientRect();
        cap.style.cssText += `;margin-left:${red.left - f.left}px;width:${green.right - red.left}px;max-width:none;padding-left:0;padding-right:0;text-align:left`;
      });
    }
    await page.waitForTimeout(1200);
    const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    let clip;
    if (s.crop) {
      clip = await page.evaluate(({ union, pad }) => {
        let l = Infinity, t = Infinity, rr = -Infinity, b = -Infinity;
        for (const spec of union) {
          const text = spec.endsWith("::text");
          for (const e of document.querySelectorAll(text ? spec.slice(0, -6) : spec)) {
            let box;
            if (text) { const g = document.createRange(); g.selectNodeContents(e); box = g.getBoundingClientRect(); } else box = e.getBoundingClientRect();
            if (!box.width || !box.height) continue;
            l = Math.min(l, box.left); t = Math.min(t, box.top); rr = Math.max(rr, box.right); b = Math.max(b, box.bottom);
          }
        }
        return { x: l - pad.l + scrollX, y: t - pad.t + scrollY, width: rr - l + pad.l + pad.r, height: b - t + pad.t + pad.b };
      }, { union: s.crop.union, pad: { t: 0, r: 0, b: 0, l: 0, ...s.crop.pad } });
    } else {
      const box = await el.boundingBox();
      clip = { x: box.x + scroll.x, y: box.y + scroll.y, width: box.width, height: box.height };
    }
    const measured = s.measure ? await page.evaluate((sel) => document.querySelector(sel).getBoundingClientRect().height, s.measure) : null;
    const png = await page.screenshot({ fullPage: true, clip });
    const feedBefore = s.counts ? await readFeed() : null;
    const capture = await page.evaluate(({ clip, counts }) => {
      const crop = { l: clip.x, t: clip.y, r: clip.x + clip.width, b: clip.y + clip.height };
      const texts = [];
      for (const e of document.querySelectorAll("body *")) {
        const r = e.getBoundingClientRect();
        const l = r.left + scrollX, t = r.top + scrollY;
        if (!(l < crop.r && l + r.width > crop.l && t < crop.b && t + r.height > crop.t)) continue;
        const own = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").trim();
        if (own) texts.push(own);
        for (const attr of ["aria-label", "alt", "title"]) if (e.getAttribute(attr)) texts.push(e.getAttribute(attr));
      }
      return { texts, stripText: counts ? document.querySelector("#live-fixes")?.innerText ?? "" : "" };
    }, { clip, counts: !!s.counts });
    const feedAfter = s.counts ? await readFeed() : null;
    return { png, cssW: clip.width, cssH: clip.height, measured, logo, texts: capture.texts, stripText: capture.stripText, feedBefore, feedAfter };
  } finally {
    await page.close();
  }
}

/** Run a command in a fresh temp folder holding the slide's files; return its output as text. */
function runCommand(slide) {
  const s = slide.source;
  const root = mkdtempSync(join(tmpdir(), "ph-kit-scan-"));
  const dir = join(root, "my-app");
  mkdirSync(dir);
  try {
    for (const [name, body] of Object.entries(s.files ?? {})) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), body);
    }
    const r = spawnSync(s.command[0], s.command.slice(1), { cwd: dir, encoding: "utf8", timeout: (s.timeoutSeconds ?? 120) * 1000, env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", npm_config_update_notifier: "false" } });
    const output = stripAnsi(`${r.stdout ?? ""}${r.stderr ?? ""}`).replace(/\s+$/, "");
    if (r.status !== 0) throw new Error(`${s.command.join(" ")} exited ${r.status ?? r.signal}: ${output.slice(0, 300)}`);
    return { command: s.command.join(" "), output, ranAt: new Date() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const mdInline = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

let feedForCounts = null;
let logoSeen = null;

for (const slide of cfg.slides) {
  if (slide.status) {
    console.log(`skip  ${slide.id}  ${slide.status}: ${slide.reason ?? ""}`);
    results.push({ id: slide.id, out: slide.out, status: "skipped", reason: `${slide.status}${slide.reason ? `: ${slide.reason}` : ""}`, caption: slide.caption });
    continue;
  }
  const s = slide.source;
  const at = new Date();
  let drawn, counts = null, sourceUrl, extraTexts = [], natural = null, http = null, scan = null;
  if (s.type === "element") {
    const cap = await captureElement(s);
    sourceUrl = `${site}${s.url}`;
    natural = cap;
    extraTexts = cap.texts;
    if (cap.logo && (s.url === "/")) logoSeen = logoSeen ?? cap.logo;
    if (s.counts) {
      const visible = stripCounts(cap.stripText);
      const against = countProblems(visible, cap.feedAfter).length === 0 ? cap.feedAfter : cap.feedBefore;
      feedForCounts = { visible, feed: against, feedBefore: cap.feedBefore, feedAfter: cap.feedAfter };
      counts = { visibleInSlide: visible, liveFeed: against };
    }
    const b64 = cap.png.toString("base64");
    const scale = s.fill ? Math.min(canvas.width / cap.cssW, (stageH - 16) / cap.cssH) : Math.min(1, (canvas.width - 48) / cap.cssW, (stageH - 48) / cap.cssH);
    drawn = await draw(canvas.width, canvas.height, `<div id="ph"><div class="stage"><img alt="" style="width:${cap.cssW * scale}px;height:${cap.cssH * scale}px" src="data:image/png;base64,${b64}"></div>${captionHtml(slide.caption)}</div>`);
  } else if (s.type === "command") {
    const run = runCommand(slide);
    scan = run.output;
    sourceUrl = `command: ${run.command}`;
    drawn = await draw(canvas.width, canvas.height, `<div id="ph"><div class="stage"><div class="text"><pre><span class="prompt">$</span> ${esc(run.command.replace(/^npx -y /, "npx -y "))}\n${esc(run.output)}</pre></div></div>${captionHtml(slide.caption)}</div>`);
  } else {
    sourceUrl = `${site}${s.url}`;
    const r = await fetch(sourceUrl, { cache: "no-store" });
    http = { status: r.status, body: await r.text() };
    const a = extractAgents(http.body, s.rows ?? 4);
    const head = a.header.map((h) => `<th>${esc(h)}</th>`).join("");
    const rows = a.rows.map((row) => `<tr>${row.map((c) => `<td>${mdInline(c)}</td>`).join("")}</tr>`).join("");
    drawn = await draw(canvas.width, canvas.height, `<div id="ph"><div class="stage"><div class="text"><h1>${esc(a.title)}</h1><p class="lede">${mdInline(a.paragraph)}</p><h2>${esc(a.heading)}</h2><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div></div>${captionHtml(slide.caption)}</div>`);
  }
  // Standing rule: every claim is checked against a live value before the slide is written.
  const ctx = { feed: await readFeed(), dom: extraTexts.join(" "), scan, http, caption: slide.caption };
  const claimResults = slide.claims.map((c) => ({ text: c.text, source: c.source, check: c.check.kind, problems: claimProblems(c, ctx) }));
  for (const c of claimResults) check(slide.id, `claim "${c.text}" holds against live ${c.source}`, c.problems);
  if (claimResults.some((c) => c.problems.length)) {
    console.log(`refused  ${slide.id}  ${slide.out} not written: a claim failed`);
    results.push({ id: slide.id, out: slide.out, status: "refused", reason: "a claim failed", claims: claimResults, caption: slide.caption });
    continue;
  }
  writeFileSync(join(outDir, slide.out), drawn.png);
  const size = pngSize(drawn.png);
  check(slide.id, `${slide.out} is ${SLIDE_SIZE.width}x${SLIDE_SIZE.height}`, sizeProblems(size, SLIDE_SIZE));
  check(slide.id, "no hero headline or the word 'automatically' in the crop", slideTextProblems([...extraTexts, ...drawn.texts]));
  check(slide.id, "text fits the slide and Geist loaded", [...(drawn.overflow ? ["text overflows the slide"] : []), ...(drawn.fontsOk ? [] : ["Geist did not load"])]);
  results.push({ id: slide.id, out: slide.out, status: "rendered", source: sourceUrl, capturedAt: stamps(at), counts, caption: slide.caption, size, claims: claimResults, natural: natural ? { selector: s.selector, cssWidth: Math.round(natural.cssW), cssHeight: Math.round(natural.cssH) } : undefined });
  console.log(`done  ${slide.id}  ${slide.out}`);
}

// Check 4: the strip's visible counts equal the feed read in the same run.
const stripSlide = cfg.slides.find((x) => x.source?.counts);
if (stripSlide && !stripSlide.status) check(stripSlide.id, "counts in the strip equal the live feed read in this run", feedForCounts ? countProblems(feedForCounts.visible, feedForCounts.feed) : ["strip not captured"]);

// Check 5: the header wordmark is logo B.
check("logo", "header wordmark reads 'spooky particles.' (logo B)", logoSeen ? logoProblems(logoSeen) : ["no header wordmark captured"]);

// Check: a caption must not claim more than the feed shows (e.g. "Every fix" while loops closed < fixes).
if (feedForCounts) {
  for (const slide of cfg.slides) {
    if (!slide.status) check(slide.id, "caption does not claim more than the live feed shows", captionTruthProblems(slide.caption, feedForCounts.feed));
  }
}

// Thumbnail: the core of the trace (readout, both dots, the span line), from the same DOM as slide 1, 3x then downsampled.
const thumbSource = cfg.thumbnail.source;
const thumbCap = await captureElement(thumbSource);
if (thumbCap) {
  const t = cfg.thumbnail.size, pad = 8;
  const scale = Math.min((t - 2 * pad) / thumbCap.cssW, (t - 2 * pad) / thumbCap.cssH);
  check("thumbnail", `readout text is at least ${MIN_THUMB_TEXT_PX} px tall in the ${t}px output`, thumbReadoutProblems(thumbCap.measured * scale));
  const drawnThumb = await draw(t, t, `<div id="ph"><div class="stage"><img alt="" style="width:${thumbCap.cssW * scale}px;height:${thumbCap.cssH * scale}px" src="data:image/png;base64,${thumbCap.png.toString("base64")}"></div></div>`);
  writeFileSync(join(outDir, cfg.thumbnail.out), drawnThumb.png);
  const size = pngSize(drawnThumb.png);
  check("thumbnail", `${cfg.thumbnail.out} is ${THUMB_SIZE.width}x${THUMB_SIZE.height}`, sizeProblems(size, THUMB_SIZE));
  check("thumbnail", "no hero headline or the word 'automatically' in the crop", slideTextProblems(thumbCap.texts));
  results.push({ id: "thumbnail", out: cfg.thumbnail.out, status: "rendered", source: `${site}${thumbSource.url} (${thumbSource.selector}, crop from DOM rects)`, capturedAt: stamps(new Date()), counts: null, caption: null, size, readoutPx: Math.round(thumbCap.measured * scale) });
}

await browser.close();
finish(results, feedForCounts, 0);

function finish(items, counts, _code) {
  const failed = checks.filter((c) => !c.ok);
  const clip = cfg.clip ? { out: cfg.clip.out, status: cfg.clip.status, reason: cfg.clip.reason } : null;
  const manifest = {
    generatedAt: stamps(new Date()),
    site,
    outputs: items,
    skipped: items.filter((i) => i.status === "skipped").map((i) => ({ id: i.id, reason: i.reason })),
    clip,
    checks,
    ok: failed.length === 0,
  };
  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`\n${items.filter((i) => i.status === "rendered").length} rendered, ${manifest.skipped.length} skipped, ${failed.length} checks failed. Manifest: ${join(outDir, "manifest.json")}`);
  process.exit(failed.length ? 1 : 0);
}
