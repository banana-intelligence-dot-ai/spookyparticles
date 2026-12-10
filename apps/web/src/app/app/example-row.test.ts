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
import { elapsed, TRACE } from "../_landing/trace";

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
    expect(html).toContain(">Example<");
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
      expect(html.indexOf("is-primary")).toBeLessThan(html.indexOf(">Example<"));
      expect(html.indexOf(">Example<")).toBeLessThan(html.indexOf("Other ways to set up"));
    }
    expect(onboarding({ goal: null })).not.toContain(">Example<");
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
  it("imports only the pair glyph module and the record, never the trace animation", () => {
    const imports = (file: string) => [...readFileSync(new URL(file, import.meta.url), "utf8").matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]);
    expect(imports("./example-row.tsx")).toEqual(["../_landing/live-fixes", "../_landing/incident"]);
    expect(imports("../_landing/live-fixes.tsx")).toEqual(["react"]);
  });
});
