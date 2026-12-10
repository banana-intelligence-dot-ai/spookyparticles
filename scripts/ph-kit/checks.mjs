// Pure checks for the Product Hunt kit renderer (render.mjs). No browser, no network: unit-tested in
// apps/web/src/lib/ph-kit.test.ts.

export const SLIDE_SIZE = { width: 1270, height: 760 };
export const THUMB_SIZE = { width: 240, height: 240 };
export const CAPTION_MAX_WORDS = 8;

/** Words and phrases a caption may not contain (house rules for public copy). */
export const BANNED_CAPTION = ["self-healing", "fixes itself", "24/7", "first", "only", "acquire", "handshake", "probably exists"];

/** Text that may not appear inside a slide: the hero headline and the word "automatically". */
export const BANNED_SLIDE = [/Nothing you ship breaks quietly\.?/i, /\bautomatically\b/i];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Problems with one caption: dashes, banned words, word count. Empty array means it passes. */
export function captionProblems(caption) {
  const out = [];
  if (typeof caption !== "string" || !caption.trim()) return ["is empty"];
  if (/[–—]/.test(caption)) out.push("has an em or en dash");
  for (const w of BANNED_CAPTION) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(w)}($|[^\\p{L}\\p{N}])`, "iu");
    if (re.test(caption)) out.push(`has banned word "${w}"`);
  }
  const words = caption.trim().split(/\s+/).length;
  if (words > CAPTION_MAX_WORDS) out.push(`has ${words} words (max ${CAPTION_MAX_WORDS})`);
  return out;
}

export const MIN_THUMB_TEXT_PX = 40;

/** A caption may not say "Every ..." when the feed shows fewer closed loops than fixes: not every fix was checked live. */
export function captionTruthProblems(caption, feed) {
  const out = [];
  if (feed && feed.loopClosed < feed.fixed && /^\s*every\b/i.test(caption)) out.push(`starts with "Every" but only ${feed.loopClosed} of ${feed.fixed} fixes are closed loops`);
  return out;
}

/** The readout's text height in the thumbnail output, in px, must be at least MIN_THUMB_TEXT_PX. */
export function thumbReadoutProblems(px, min = MIN_THUMB_TEXT_PX) {
  return Number.isFinite(px) && px >= min ? [] : [`readout is ${Number.isFinite(px) ? Math.round(px) : "unmeasured"} px tall, need ${min}`];
}

/*
 * Claims: standing rule that every claim a slide makes is checked against a live number before the slide is written.
 * A claim is { text, source, check }. `source` names where the live value comes from: feed, dom, scan or http.
 * ctx: { feed, dom (text captured from the page), scan (command output), http: { status, body }, caption }.
 */
export const CLAIM_SOURCES = ["feed", "dom", "scan", "http"];
export const CLAIM_KINDS = ["text-contains", "feed-min", "no-every-when-partial", "http-ok"];
const squash = (s) => String(s ?? "").replace(/\s+/g, "").toLowerCase();

/** Problems with one claim against the live context. Empty array means the claim holds. */
export function claimProblems(claim, ctx) {
  const c = claim.check ?? {};
  const out = [];
  if (c.kind === "text-contains") {
    const hay = squash(claim.source === "scan" ? ctx.scan : claim.source === "http" ? ctx.http?.body : ctx.dom);
    for (const needle of c.all ?? []) if (!hay.includes(squash(needle))) out.push(`"${needle}" not found in the live ${claim.source}`);
    if (!(c.all ?? []).length) out.push("no needles to look for");
  } else if (c.kind === "feed-min") {
    const v = ctx.feed?.[c.field];
    if (!Number.isFinite(v) || v < c.min) out.push(`feed ${c.field} is ${v ?? "missing"}, need at least ${c.min}`);
  } else if (c.kind === "no-every-when-partial") {
    out.push(...captionTruthProblems(ctx.caption ?? "", ctx.feed));
  } else if (c.kind === "http-ok") {
    if (ctx.http?.status !== 200) out.push(`status ${ctx.http?.status ?? "none"}, need 200`);
    if (c.contains && !squash(ctx.http?.body).includes(squash(c.contains))) out.push(`body does not mention "${c.contains}"`);
  } else out.push(`unknown claim check "${c.kind}"`);
  return out;
}

/** A slide's claims list must exist, be non-empty and well formed. */
export function claimsConfigProblems(slide) {
  const claims = slide.claims;
  if (!Array.isArray(claims) || !claims.length) return [`${slide.id}: no claims list`];
  const out = [];
  for (const [i, c] of claims.entries()) {
    if (!c.text) out.push(`${slide.id}: claim ${i + 1} has no text`);
    if (!CLAIM_SOURCES.includes(c.source)) out.push(`${slide.id}: claim ${i + 1} has unknown source`);
    if (!CLAIM_KINDS.includes(c.check?.kind)) out.push(`${slide.id}: claim ${i + 1} has unknown check`);
  }
  return out;
}

/** Banned slide text found in a list of DOM text strings. Returns the matching snippets. */
export function slideTextProblems(texts) {
  const hits = [];
  for (const t of texts) {
    for (const re of BANNED_SLIDE) {
      const m = String(t).match(re);
      if (m) hits.push(m[0]);
    }
  }
  return hits;
}

/** Width and height from a PNG buffer's IHDR chunk, or null when it is not a PNG. */
export function pngSize(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!buf || buf.length < 24 || sig.some((b, i) => buf[i] !== b)) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

export function sizeProblems(size, want) {
  if (!size) return ["not a PNG"];
  return size.width === want.width && size.height === want.height ? [] : [`${size.width}x${size.height}, want ${want.width}x${want.height}`];
}

/** Validate the config shape: unique ids and outputs, a valid caption on every slide, a known source or a skip status. */
export function configProblems(cfg) {
  const out = [];
  const slides = Array.isArray(cfg?.slides) ? cfg.slides : [];
  if (!slides.length) out.push("no slides");
  const ids = new Set();
  const outs = new Set();
  for (const s of slides) {
    if (!s.id) out.push("a slide has no id");
    if (ids.has(s.id)) out.push(`${s.id}: duplicate id`);
    ids.add(s.id);
    if (!s.out || !/\.png$/.test(s.out)) out.push(`${s.id}: out must be a .png name`);
    if (outs.has(s.out)) out.push(`${s.id}: duplicate output ${s.out}`);
    outs.add(s.out);
    for (const p of captionProblems(s.caption)) out.push(`${s.id}: caption ${p}`);
    out.push(...claimsConfigProblems(s));
    if (!s.status && !["element", "command", "markdown"].includes(s.source?.type)) out.push(`${s.id}: unknown source type`);
  }
  return out;
}

/** The loop-closed counts visible in the strip's text: "22 loops closed since Nov 10." and "258 fixes in all." */
export function stripCounts(text) {
  const closed = text.match(/(\d[\d,]*)\s+loops closed/i);
  const all = text.match(/(\d[\d,]*)\s+fixes in all/i);
  const n = (m) => (m ? Number(m[1].replace(/,/g, "")) : null);
  return { loopsClosed: n(closed), fixesInAll: n(all) };
}

/** Compare the strip's visible counts with the feed. Empty array means they match. */
export function countProblems(visible, feed) {
  const out = [];
  if (visible.loopsClosed === null) out.push("no 'loops closed' count in the strip");
  else if (visible.loopsClosed !== feed.loopClosed) out.push(`strip says ${visible.loopsClosed} loops closed, feed says ${feed.loopClosed}`);
  if (visible.fixesInAll !== null && visible.fixesInAll !== feed.fixed) out.push(`strip says ${visible.fixesInAll} fixes in all, feed says ${feed.fixed}`);
  return out;
}

/** Logo B: the header wordmark reads "spooky particles" followed by the dot mark, so "spooky particles.". */
export function logoProblems({ text, hasDot }) {
  const out = [];
  if ((text ?? "").trim() !== "spooky particles") out.push(`wordmark text is "${(text ?? "").trim()}"`);
  if (!hasDot) out.push("wordmark has no dot mark");
  return out;
}

/** From agents.md: the title, the first paragraph, the Do heading and the first `rows` rows of the Do table. */
export function extractAgents(md, rows = 4) {
  const lines = md.split("\n");
  const titleAt = lines.findIndex((l) => /^#\s/.test(l));
  const title = titleAt >= 0 ? lines[titleAt].replace(/^#\s+/, "") : "";
  const paragraph = [];
  for (const l of lines.slice(titleAt + 1)) {
    if (!l.trim()) {
      if (paragraph.length) break;
      continue;
    }
    paragraph.push(l.trim());
  }
  const doAt = lines.findIndex((l) => /^##\s+Do\s*$/.test(l));
  const table = [];
  if (doAt >= 0) {
    for (const l of lines.slice(doAt + 1)) {
      if (/^\|/.test(l)) table.push(l);
      else if (table.length) break;
    }
  }
  const cells = (l) => l.replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim());
  const [head, , ...body] = table;
  return { title, paragraph: paragraph.join(" "), heading: doAt >= 0 ? "Do" : "", header: head ? cells(head) : [], rows: body.slice(0, rows).map(cells) };
}

/** Pacific and UTC stamps for a Date. */
export function stamps(d) {
  const pacific = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZoneName: "short",
  }).format(d);
  return { pacific, utc: d.toISOString() };
}
