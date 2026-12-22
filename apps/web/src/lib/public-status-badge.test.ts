import { describe, expect, it } from "vitest";
import { badgeTextWidth, formatCheckInAge, PUBLIC_STATUS_WORDS, renderStatusBadge, UNKNOWN_STATUS_BADGE } from "./public-status-badge";

/** Strict enough for the badge: tags nest, attributes quote, and only XML's five entities occur. */
function expectValidXml(xml: string) {
  expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  expect(xml).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
  const tags = [...xml.matchAll(/<\/?([a-z]+)(?:\s[^>]*)?\/?\s*>/gi)].map((match) => match[0]);
  const stack: string[] = [];
  for (const tag of tags) {
    if (tag.startsWith("</")) expect(stack.pop()).toBe(tag.slice(2, -1));
    else if (!tag.endsWith("/>")) stack.push(tag.match(/^<([a-z]+)/i)?.[1] as string);
  }
  expect(stack).toEqual([]);
}

describe("public status badge", () => {
  it("shows all five playful states, colors, and compact last check-in age", () => {
    const now = Date.parse("2026-12-18T12:02:30Z");
    const cases = [
      ["up", "spooky is watching", "#2F7D4F", "#fff"],
      ["late", "spooky is worried", "#9A6B1F", "#fff"],
      ["down", "spooky saw it die", "#B23A3A", "#fff"],
      ["paused", "spooky is asleep", "#4A5160", "#fff"],
      ["unknown", "spooky is waiting", "#9F9F9F", "#1A1A1F"],
    ] as const;
    for (const [status, words, color, textColor] of cases) {
      const svg = renderStatusBadge({ name: "Nightly", status, lastCheckIn: "2026-12-18T12:00:00Z" }, now);
      expect(PUBLIC_STATUS_WORDS[status]).toBe(words);
      expect(svg).toContain(status === "unknown" ? words : `${words} 2m ago`);
      expect(svg).toContain(color);
      expect(svg).toContain(`fill="#1A1A1F"`);
      expect(svg).toContain(`class="ghost"`);
      expect(svg).toContain(`fill="#E8C06A"`);
      expect(svg).toContain(`<text x=`);
      expect(svg).toMatch(new RegExp(`<text [^>]*fill="${textColor}"`));
      expect(svg).toContain('height="20"');
      expect(svg).not.toContain(" · ");
    }
    expect(cases[3][2]).not.toBe(cases[4][2]);
    expect(formatCheckInAge(null, now)).toBe("");
  });

  it("is valid XML and escapes a job name containing XML punctuation", () => {
    const svg = renderStatusBadge({ name: `worker <&"`, status: "up", lastCheckIn: null }, 0);
    expectValidXml(svg);
    expect(svg).toContain("worker &lt;&amp;&quot;");
    expect(svg).not.toContain(`worker <&"`);
  });

  it("keeps one fixed valid waiting image", () => {
    expectValidXml(UNKNOWN_STATUS_BADGE);
    expect(UNKNOWN_STATUS_BADGE).toContain("spooky is waiting");
    expect(UNKNOWN_STATUS_BADGE).not.toContain("ago");
    expect(renderStatusBadge(null, 0)).toBe(UNKNOWN_STATUS_BADGE);
  });

  it("draws a ghost with a reduced-motion-safe six-second blink", () => {
    const svg = renderStatusBadge({ name: "Nightly", status: "up", lastCheckIn: "2026-12-18T12:00:00Z" }, Date.parse("2026-12-18T12:02:30Z"));
    expect(svg).toContain('class="ghost"');
    expect(svg).toContain('class="ghost-mark"');
    expect(svg).toContain('scale(1.15)');
    expect(svg).toContain('class="ghost-eyes"');
    expect(svg).toContain("animation:blink 6s");
    expect(svg).toContain("@media (prefers-reduced-motion:reduce)");
  });

  it("keeps every state under 2 KB with a 60-character job name", () => {
    const name = "x".repeat(60);
    for (const status of ["up", "late", "down", "paused", "unknown"] as const) {
      const svg = renderStatusBadge({ name, status, lastCheckIn: "2026-12-18T12:00:00Z" }, Date.parse("2026-12-18T12:02:30Z"));
      expect(Buffer.byteLength(svg)).toBeLessThan(2_000);
    }
  });

  it("sizes the longest state from the fixed Verdana character table without clipping", () => {
    const text = "spooky saw it die 2m ago";
    const svg = renderStatusBadge({ name: "Nightly", status: "down", lastCheckIn: "2026-12-18T12:00:00Z" }, Date.parse("2026-12-18T12:02:30Z"));
    const totalWidth = Number(svg.match(/<svg[^>]+ width="(\d+)"/)?.[1]);
    const rightWidth = Number(svg.match(/class="state-bg"[^>]+ width="(\d+)"/)?.[1]);
    expect(rightWidth).toBeGreaterThanOrEqual(Math.ceil(badgeTextWidth(text) + 16));
    expect(totalWidth).toBe(rightWidth + 28);
  });
});
