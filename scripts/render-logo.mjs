// Renders the favicon: apps/web/src/app/favicon.ico (16, 32 and 48 px PNGs in one ICO) and the tab shots in
// docs/screens/t8/ (16 and 32 px on a light and a dark tab, at true size and enlarged 8x).
// Needs a headless browser, so run it on the Agent Mac or in CI, never from a session's own shell:
//   node scripts/render-logo.mjs
// Opens no network connection: the page is built from a local file and a data URL.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const svg = readFileSync(join(root, "apps/web/src/app/icon.svg"), "utf8");
const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
const SIZES = [16, 32, 48];
const TABS = { light: "#dee1e6", dark: "#202124" };

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

/** The icon alone at one size, on transparent, as PNG bytes. */
async function icon(px) {
  await page.setViewportSize({ width: px, height: px });
  await page.setContent(`<body style="margin:0;background:transparent"><img src="${dataUrl}" width="${px}" height="${px}" style="display:block"></body>`);
  await page.evaluate(() => document.querySelector("img").decode());
  return page.screenshot({ omitBackground: true });
}

const pngs = new Map();
for (const px of SIZES) pngs.set(px, await icon(px));

// ICO: a 6 byte header, a 16 byte entry per image, then the PNG files.
const head = Buffer.alloc(6 + 16 * SIZES.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(SIZES.length, 4);
let offset = head.length;
SIZES.forEach((px, i) => {
  const e = 6 + 16 * i;
  head[e] = px;
  head[e + 1] = px;
  head.writeUInt16LE(1, e + 4);
  head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs.get(px).length, e + 8);
  head.writeUInt32LE(offset, e + 12);
  offset += pngs.get(px).length;
});
writeFileSync(join(root, "apps/web/src/app/favicon.ico"), Buffer.concat([head, ...SIZES.map((px) => pngs.get(px))]));

// The shots: each size on each tab color, true size on the left and 8x with hard pixels on the right.
const out = join(root, "docs/screens/t8");
mkdirSync(out, { recursive: true });
const cell = (bg, px) => `
  <div style="background:${bg};padding:16px;display:flex;align-items:center;gap:24px">
    <img src="${dataUrl}" width="${px}" height="${px}">
    <img src="data:image/png;base64,${pngs.get(px).toString("base64")}" width="${px * 8}" height="${px * 8}" style="image-rendering:pixelated">
  </div>`;
for (const px of [16, 32]) {
  for (const [name, bg] of Object.entries(TABS)) {
    await page.setViewportSize({ width: 24 + px * 9 + 32, height: px * 8 + 32 });
    await page.setContent(`<body style="margin:0">${cell(bg, px)}</body>`);
    await page.screenshot({ path: join(out, `favicon-${px}-${name}.png`) });
  }
}
await browser.close();
console.log(`wrote favicon.ico (${SIZES.join(", ")} px) and ${join(out, "favicon-*.png")}`);
