/**
 * T5b: the Example row on a new account's first screen. It is a drawing of our own Nov 9 catch: its numbers come from
 * the homepage's record, it writes nothing and reads nothing, it has nothing to click, and it never takes the green.
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INCIDENT } from "../_landing/incident";
import { took } from "../_landing/live-fixes";
import * as trace from "../_landing/trace";
import * as math from "../_landing/trace-math";

const { clock, elapsed, TRACE } = math;

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

const { EXAMPLE_GAP, EXAMPLE_LABEL, ExampleRow, exampleSpan } = await import("./example-row");
const { Onboarding } = await import("./onboarding");

const now = Date.parse("2026-12-08T12:00:00Z");
const onboarding = (o: { showExample?: boolean; goal?: "json" | null } = {}) =>
  renderToStaticMarkup(createElement(Onboarding, { connections: [], params: new URLSearchParams(), now, goal: o.goal ?? null, example: o.showExample ? createElement(ExampleRow) : null }));

afterEach(() => vi.unstubAllGlobals());

describe("example-not-counted", () => {
  it("is labelled an example, visibly and to a screen reader", () => {
    const html = renderToStaticMarkup(createElement(ExampleRow));
    expect(html).toContain(">Example: our production, Nov 9<");
    expect(html).toContain("Your first catch lands here.");
    expect(EXAMPLE_LABEL).toMatch(/^Example of a past Spooky catch, not your data/);
    expect(html).toContain(`aria-label="${EXAMPLE_LABEL}"`);
  });
  it("draws from the INCIDENT constant and makes no network call, so nothing is written or counted", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const html = renderToStaticMarkup(createElement(ExampleRow));
    expect(html).toContain(INCIDENT.subject);
    expect(html).toContain(INCIDENT.date);
    expect(fetchSpy).not.toHaveBeenCalled();
    const src = readFileSync(new URL("./example-row.tsx", import.meta.url), "utf8");
    expect(src).not.toMatch(/fetch\(|useEffect|useSWR|method:\s*"(POST|PUT|PATCH|DELETE)"/);
  });
});

describe("one-primary-per-arrival", () => {
  it("has nothing to click and no primary class, so the lead card keeps the one green button", () => {
    const html = renderToStaticMarkup(createElement(ExampleRow));
    expect(html).not.toMatch(/<(a|button)\b|role="(button|link)"|is-primary/);
  });
  it("puts the Example row between the lead card and the disclosure, with one primary in all", () => {
    for (const goal of [null, "json"] as const) {
      const html = onboarding({ showExample: true, goal });
      expect(html.match(/is-primary/g)).toHaveLength(1);
      expect(html.indexOf("is-primary")).toBeLessThan(html.indexOf(">Example: our production, Nov 9<"));
      expect(html.indexOf(">Example: our production, Nov 9<")).toBeLessThan(html.indexOf("Other ways to set up"));
    }
    expect(onboarding({ goal: null })).not.toContain(">Example: our production, Nov 9<");
  });
  it("gives the JSON card the other cards' shape: a sentence, a full-width button, and the second action under Other ways", () => {
    const html = onboarding({ goal: "json" });
    expect(html).toContain("You came to watch a JSON endpoint.");
    expect(html).toMatch(/<p class="[^"]*">Paste one line into your agent\./);
    expect(html).toMatch(/<button[^>]*class="[^"]*w-full[^"]*is-primary|<button[^>]*class="[^"]*is-primary[^"]*w-full/);
    const way = html.slice(html.indexOf("Other ways to set up"));
    expect(way).toContain('href="/app/jobs?add=json"');
    expect(way).toContain("Or add it here");
    expect(html.slice(0, html.indexOf("Other ways to set up"))).not.toContain("Or add it here");
  });
});

describe("landing-untouched-and-took", () => {
  it("shows the same 9m 48s the homepage trace shows, from the same INCIDENT times", () => {
    expect(EXAMPLE_GAP).toBe(TRACE.live - TRACE.fail);
    expect(exampleSpan).toBe("9m 48s");
    expect(exampleSpan).toBe(elapsed(TRACE.live - TRACE.fail));
    expect(INCIDENT.minutesToFix).toBe("9 min 48 s");
  });
  it("uses took() as the homepage does: whole minutes, 9 min", () => {
    expect(took(Math.floor(EXAMPLE_GAP / 60))).toBe("9 min");
    expect(EXAMPLE_LABEL).toContain(`fixed ${took(Math.floor(EXAMPLE_GAP / 60))} ${EXAMPLE_GAP % 60} s later`);
  });
  it("imports only the record and the trace's time math, never the trace animation or the pair glyph", () => {
    const imports = (file: string) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]);
    expect(imports("./example-row.tsx")).toEqual(["../_landing/incident", "../_landing/trace-math"]);
    expect(imports("../_landing/trace-math.ts")).toEqual(["./incident"]);
    expect(readFileSync(new URL("./example-row.tsx", import.meta.url), "utf8")).not.toContain("PairGlyph");
  });
});

describe("example-is-drawn", () => {
  const html = renderToStaticMarkup(createElement(ExampleRow));
  it("has no box: no border, surface or card class anywhere in the row", () => {
    const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/));
    expect(classes.filter((c) => /^(border|bg-|rounded|shadow|ring|surface|card|p[xy]?-)/.test(c))).toEqual([]);
  });
  it("draws one svg: exactly 2 dots (red, green) and one line", () => {
    expect(html.match(/<svg\b/g)).toHaveLength(1);
    const circles = html.match(/<circle\b[^>]*>/g) ?? [];
    expect(circles).toHaveLength(2);
    expect(circles[0]).toContain('fill="var(--red)"');
    expect(circles[1]).toContain('fill="var(--live)"');
    expect(html.match(/<line\b/g)).toHaveLength(1);
  });
  it("T5e: runs the line the full column, dots at both ends, with the two words over them", () => {
    expect(html).toContain('x1="0"');
    expect(html).toContain('x2="100%"');
    expect(html).toContain('cx="0"');
    expect(html).toContain('cx="100%"');
    expect(html).toContain(">Deploy failed<");
    expect(html).toContain(">Fix live<");
  });
  it("writes Example in sentence case, not uppercase and not tracked", () => {
    const label = html.match(/<p class="([^"]*)">Example: our production, Nov 9<\/p>/);
    expect(label).not.toBeNull();
    expect(label![1]).not.toMatch(/uppercase|tracking/);
  });
});

describe("example-times-true", () => {
  const html = renderToStaticMarkup(createElement(ExampleRow));
  it("reads its times and span from the homepage's own clock() and elapsed()", () => {
    expect(html).toContain(`${clock(TRACE.fail)} UTC`);
    expect(html).toContain(`${clock(TRACE.live)} UTC`);
    expect(html).toContain(`>${elapsed(TRACE.live - TRACE.fail)}<`);
    expect(clock(TRACE.fail)).toBe(INCIDENT.failed.failedAt);
    expect(clock(TRACE.live)).toBe(INCIDENT.fixed.readyAt);
  });
  it("holds no time or span literal in its source", () => {
    const src = readFileSync(new URL("./example-row.tsx", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(src).not.toMatch(/\d{2}:\d{2}:\d{2}|\d+m \d{2}s/);
  });
});

describe("homepage-unchanged", () => {
  it("trace.tsx only re-exports the shared math, so the homepage uses the very same functions", () => {
    expect(trace.clock).toBe(math.clock);
    expect(trace.at).toBe(math.at);
    expect(trace.elapsed).toBe(math.elapsed);
    expect(trace.TRACE).toBe(math.TRACE);
  });
});
