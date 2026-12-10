/**
 * T5: a new account's first screen has ONE lead card with ONE green button. Every other way to set up sits once under
 * "Other ways to set up", closed by default. These tests list every action that existed before and prove each is still
 * reachable in two clicks or fewer, that the disclosure is a real button, and that a bad lead never takes Now down.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "./connection-model";
import type { OpenReport } from "@/lib/open-items";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { linkSocial: async () => undefined, useSession: () => ({ data: null, isPending: true }) } }));

const { NowScreen } = await import("./now-view");
const { ExampleRow } = await import("./example-row");
const { AgentBannerView } = await import("./agent-banner");
const { arrivalCheckKind, leadFor } = await import("./onboarding");

const INSTALL = "/api/connect/vercel/start?ref=h7";
const report = {
  summary: { open: 0, onYou: 0, withAgents: 0, fixed: 0, fixedByAgents: 0, medianFixMinutes: null, watching: 0, notWatched: 0, agents: 0, windowDays: 30 },
  onYou: [], withAgents: [], recentFixes: [],
} as unknown as OpenReport;
const actions = { clear: async () => null, restore: async () => null, stop: async () => null, resume: async () => null, send: async () => ({ ok: true, message: "" }) };
const synced = { id: "v1", provider: "vercel", status: "active", sync: { phase: "done", finishedAt: "2026-12-08T11:05:00Z" }, lastSyncedAt: "2026-12-08T11:05:00Z" } as unknown as Connection;
const ASK = "EMAIL-ASK-CARD";

const render = (o: { vercel?: boolean; goal?: unknown; connections?: Connection[] } = {}) =>
  renderToStaticMarkup(
    createElement(NowScreen, {
      banner: (demoted: boolean) => createElement(AgentBannerView, { demoted }),
      ask: createElement("p", null, ASK),
      example: createElement(ExampleRow),
      ready: true,
      connectionsReady: true,
      report,
      connections: o.connections ?? [],
      params: new URLSearchParams(),
      error: null,
      now: 1,
      actions,
      installUrl: INSTALL,
      signedInWithVercel: o.vercel ?? false,
      goal: (o.goal ?? null) as never,
    }),
  );

const REGION = /<div id="([^"]+)" role="region"[^>]*>/;
const split = (html: string) => {
  const m = REGION.exec(html);
  expect(m).not.toBeNull();
  return { id: m![1], above: html.slice(0, m!.index), region: html.slice(m!.index) };
};
const words = (html: string) => html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
const primaries = (html: string) => html.match(/<(?:a|button)[^>]*class="[^"]*\bis-primary\b/g)?.length ?? 0;
const count = (html: string, needle: string) => html.split(needle).length - 1;

/** Every action the first screen had before T5: where it points, or the label of a button. */
const OLD_ACTIONS = [
  { name: "Connect Vercel", find: 'href="/app/settings?vercel=open#vercel"' },
  { name: "Add a URL", find: 'href="/app/jobs?add=page"' },
  { name: "Copy the setup line", find: ">Copy the setup line<" },
  { name: "Install on GitHub", find: 'href="/api/connect/github/start?next=/app"' },
  { name: "Connect with an agent", find: 'href="/app/agents?connect=1"' },
  { name: "Install on Vercel", find: `href="${INSTALL}"` },
] as const;

const ARRIVALS = [
  { name: "JSON goal", args: { goal: "json" as const }, lead: ["Have your agent do it"], leads: ["Have your agent do it"] },
  { name: "Vercel sign-in", args: { vercel: true }, lead: ["Connect Vercel"], leads: ["Connect Vercel"] },
  { name: "no arrival", args: {}, lead: ["Add a URL"], leads: ["Add a URL"] },
] as const;

describe("one lead card, one primary (T5)", () => {
  for (const a of ARRIVALS) {
    it(`${a.name}: exactly one primary, and it is the lead's button, above the closed disclosure`, () => {
      const html = render(a.args);
      const { above } = split(html);
      expect(primaries(html)).toBe(1);
      expect(primaries(above)).toBe(1);
      expect(above).toContain(a.lead[0]);
      expect(html).not.toContain("Connect your coding agent");
    });
  }

  it("above the fold is 80 words or fewer, and has no dashes", () => {
    for (const a of ARRIVALS) {
      const { above } = split(render(a.args));
      expect(words(above)).toBeLessThanOrEqual(80);
      expect(above).not.toMatch(/[–—]/);
    }
  });

  it("no empty radio marks: rows are plain list items", () => {
    for (const a of ARRIVALS) {
      const html = render(a.args);
      expect(html).not.toContain("Not started");
      expect(html).not.toContain('role="img"');
    }
  });
});

describe("every old action is reachable in two clicks or fewer (T5)", () => {
  for (const a of ARRIVALS) {
    it(`${a.name}: each old action is the lead or inside the disclosure, and each destination appears once`, () => {
      const html = render(a.args);
      const { above, region } = split(html);
      for (const old of OLD_ACTIONS) {
        // A Vercel sign-in never had the install card (B16), so it is not offered there either.
        if (a.name === "Vercel sign-in" && old.name === "Install on Vercel") {
          expect(html).not.toContain(old.find);
          continue;
        }
        const inLead = above.includes(old.find);
        const inRegion = region.includes(old.find);
        expect(inLead || inRegion, `${old.name} is rendered`).toBe(true);
        expect(count(html, old.find), `${old.name} appears once`).toBe(1);
      }
      if (a.name === "JSON goal") {
        // T5b: the second action moved out of the lead card into the disclosure.
        expect(above).not.toContain('href="/app/jobs?add=json"');
        expect(region).toContain('href="/app/jobs?add=json"');
        expect(above).toContain("Have your agent do it");
      }
    });
  }
});

describe("the disclosure (T5)", () => {
  it("is a button with aria-expanded, closed, that controls a hidden region, and not out of the tab order", () => {
    const html = render();
    const { id, above } = split(html);
    const button = /<button[^>]*aria-expanded="false"[^>]*>/.exec(above.slice(above.lastIndexOf("<button")));
    expect(button).not.toBeNull();
    expect(button![0]).toContain(`aria-controls="${id}"`);
    expect(button![0]).toContain('type="button"');
    expect(button![0]).not.toContain("tabindex");
    expect(above).toContain("Other ways to set up");
    const safe = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    expect(html).toMatch(new RegExp(`<div id="${safe}" role="region"[^>]*\\bhidden=""`));
  });
});

describe("the email ask (T5)", () => {
  it("waits until setup is done: not on the first screen", () => {
    expect(render()).not.toContain(ASK);
    expect(render({ goal: "json" })).not.toContain(ASK);
    expect(render({ connections: [synced] })).toContain(ASK);
  });
});

describe("a bad lead leaves the rest of Now working (T5)", () => {
  it("arrival data that is not text names no goal and does not throw", () => {
    for (const junk of [{}, [], 7, true, { ref: "seo-json" }, "{not json", undefined]) {
      expect(() => arrivalCheckKind(junk, junk)).not.toThrow();
      expect(arrivalCheckKind(junk, junk)).toBeNull();
    }
  });
  it("an unknown goal falls to the next lead and the screen still has one primary", () => {
    expect(leadFor("bogus", false)).toBe("url");
    expect(leadFor("bogus", true)).toBe("vercel");
    expect(leadFor("__proto__", false)).toBe("url");
    const html = render({ goal: "bogus" });
    expect(primaries(html)).toBe(1);
    expect(html).toContain("Add a URL");
    expect(html).toContain("Other ways to set up");
  });
});
