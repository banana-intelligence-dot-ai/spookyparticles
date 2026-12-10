import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LOCKUP, LOGO_GREEN, MARK } from "./logo";

const WEB = fileURLToPath(new URL("../..", import.meta.url));
const read = (p: string) => readFileSync(join(WEB, p), "utf8");

/** OKLCH to linear sRGB (Bjorn Ottosson's matrices), then WCAG relative luminance. */
function lum([L, C, h]: number[]) {
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  const [r, g, bl] = rgb.map((x) => Math.min(1, Math.max(0, x)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
function hexLum(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (x: number, y: number) => (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);

describe("the green full stop", () => {
  const css = read("src/app/globals.css");
  const light = css.slice(css.indexOf("@media (prefers-color-scheme: light)"));
  const oklch = (block: string) => (/--accent:\s*oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/.exec(block) ?? []).slice(1).map(Number);

  it("is the existing accent token, 3:1 or better against the page on light and on dark", () => {
    expect(oklch(light)).toHaveLength(3);
    expect(ratio(lum(oklch(light)), hexLum(/--bg:\s*(#[0-9a-f]{6})/.exec(light)![1]))).toBeGreaterThanOrEqual(3);
    const dark = css.slice(0, css.indexOf("@media (prefers-color-scheme: light)"));
    expect(ratio(lum(oklch(dark)), hexLum(/--bg:\s*(#[0-9a-f]{6})/.exec(dark)![1]))).toBeGreaterThanOrEqual(3);
  });

  it("keeps the logo files' own light-page green dark enough too", () => {
    const onLight = read("../../brand/logo/lockup-on-light.svg");
    const hex = /<circle[^>]*fill="(#[0-9a-f]{6})"/.exec(onLight)![1];
    expect(ratio(hexLum(hex), hexLum("#f5f4f0"))).toBeGreaterThanOrEqual(3);
  });
});

describe("logo B is the only logo", () => {
  /** Every source file under apps/web/src and public, minus tests (which name the old marks to forbid them). */
  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      if (statSync(p).isDirectory()) return files(p);
      return /\.(tsx?|svg|css|md|json|txt)$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : [];
    });
  }

  it("has no dashed-ring glyph left: not the header's, the favicon's or the home-screen icon's", () => {
    // The old marks drew a dotted circle (stroke-dasharray 1.8 2.6, 1.6 2.4 or 1.4 2.2) around a hub circle.
    const old = /dasharray="(1\.8 2\.6|1\.6 2\.4|1\.4 2\.2)"|6fcf8e/i;
    const hits = [...files(join(WEB, "src")), ...files(join(WEB, "public"))].filter((f) => old.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
    expect(read("src/components/brand.tsx")).not.toMatch(/<svg|<circle|orbit/);
  });

  it("serves the favicon as an SVG with a single green period, the s drawn as one path", () => {
    const svg = read("src/app/icon.svg");
    expect(svg).toContain(MARK.d);
    expect(svg).toContain(LOGO_GREEN);
    expect(svg).not.toContain("stroke");
    expect((svg.match(/<circle/g) ?? []).length).toBe(1);
  });

  it("ships a favicon.ico with 16, 32 and 48 px images", () => {
    const p = join(WEB, "src/app/favicon.ico");
    expect(existsSync(p)).toBe(true);
    const ico = readFileSync(p);
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const n = ico.readUInt16LE(4);
    expect(Array.from({ length: n }, (_, i) => ico[6 + 16 * i])).toEqual([16, 32, 48]);
  });

  it("keeps the lockup files and the code's outline in step", () => {
    for (const f of ["lockup-on-dark", "lockup-on-light", "lockup-one-color"]) expect(read(`../../brand/logo/${f}.svg`)).toContain(LOCKUP.d);
    for (const f of ["mark-on-dark", "mark-on-light", "mark-one-color"]) expect(read(`../../brand/logo/${f}.svg`)).toContain(MARK.d);
  });

});
