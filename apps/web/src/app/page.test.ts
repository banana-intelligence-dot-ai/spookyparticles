/**
 * T1b: the homepage's closed-loop count and strip come from one server read, in the server HTML.
 * The sign-in pieces are stubbed (they need a browser session); everything else renders for real.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ publicFeed: vi.fn() }));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("@/lib/public-fixes", () => ({ publicFeed: mocks.publicFeed }));
vi.mock("next/link", () => ({ default: ({ href, children }: { href: string; children?: unknown }) => createElement("a", { href }, children as never) }));
vi.mock("./sign-in", () => ({ NavSignIn: () => null, SignIn: () => null }));
vi.mock("./_landing/signin-notice", () => ({ SignInNotice: () => null }));
vi.mock("./_landing/paste-prompt", () => ({ PastePrompt: () => null }));
vi.mock("@/lib/env", () => ({ vercelIntegrationConfig: () => null, vercelSignInConfig: () => null }));
vi.mock("@/lib/vercel-integration", () => ({ vercelInstallStartUrl: () => "/install" }));

import Landing from "./page";
import type { Feed, PublicFix } from "./_landing/live-fixes";

const fix = (n: number, closed: boolean): PublicFix => ({
  id: `f${String(n).padStart(3, "0")}`,
  at: new Date(Date.UTC(2026, 10, 10) + n * 3_600_000).toISOString(),
  what: "Scheduled job went quiet",
  minutes: 20 + n,
  ...(closed ? { agent: true as const, checked: true as const } : {}),
});

/** 100 fixes with `closedCount` closed loops spread evenly across them, newest first. */
const hundred = (closedCount: number): PublicFix[] =>
  Array.from({ length: 100 }, (_, n) => fix(n, n % Math.floor(100 / closedCount) === 0 && n / Math.floor(100 / closedCount) < closedCount)).reverse();

/** What the server query returns: totals over everything, rows narrowed to the newest closed loops. */
const serverFeed = (fixes: PublicFix[], limit = 5): Feed => {
  const closed = fixes.filter((f) => f.agent && f.checked);
  return { fixed: fixes.length, loopClosed: closed.length, medianMinutes: 40, since: "2026-11-10T00:00:00.000Z", fixes: closed.slice(0, limit), more: closed.length > limit, checkedAt: "2026-12-09T12:00:00.000Z" };
};

const render = async () => renderToStaticMarkup(await Landing());
const visibleRows = (html: string) => html.split('id="fix-list"')[0].match(/class="fix-row"/g)?.length ?? 0;

// Braces matter: a returned function is run by vitest as a cleanup hook.
beforeEach(() => {
  mocks.publicFeed.mockReset();
});

describe("strip-min-5-loopclosed", () => {
  it("shows exactly the newest 5 closed loops from 100 fixes with 22 closed", async () => {
    const fixes = hundred(22);
    expect(fixes.filter((f) => f.agent && f.checked)).toHaveLength(22);
    mocks.publicFeed.mockResolvedValue(serverFeed(fixes));
    const html = await render();
    expect(visibleRows(html)).toBe(5);
    const newest5 = fixes.filter((f) => f.agent && f.checked).slice(0, 5);
    for (const f of newest5) expect(html).toContain(`dateTime="${f.at}"`);
    expect(html.match(/class="fix-agent"/g)).toHaveLength(5);
    expect(html).not.toContain("data-example");
  });

  it("shows 3 when only 3 closed", async () => {
    mocks.publicFeed.mockResolvedValue(serverFeed(hundred(3)));
    expect(visibleRows(await render())).toBe(3);
  });
});

describe("count-and-strip-one-query", () => {
  it("calls the server query once per render, with the closed filter and 5 rows, and the header equals loopClosed", async () => {
    mocks.publicFeed.mockResolvedValue(serverFeed(hundred(22)));
    const html = await render();
    expect(mocks.publicFeed).toHaveBeenCalledTimes(1);
    expect(mocks.publicFeed).toHaveBeenCalledWith({ loop: "closed", limit: 5 });
    expect(/data-loop-chip="true">(\d+)<span/.exec(html)?.[1]).toBe("22");
    expect(/tabular-nums">(\d+)<\/span> loops closed/.exec(html)?.[1]).toBe("22");
  });
});

describe("ssr-has-count", () => {
  it("has the count and the sentence in the raw server HTML", async () => {
    mocks.publicFeed.mockResolvedValue(serverFeed(hundred(22)));
    const html = await render();
    expect(html).toContain("loops closed since");
    expect(html).toMatch(/tabular-nums">22<\/span> loops closed since Nov 10/);
  });
});

describe("ssr-query-fails", () => {
  it("still renders, with the labelled example from the trace and no loops-closed number", async () => {
    mocks.publicFeed.mockImplementation(() => {
      throw new Error("db down");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = await render();
    expect(html).toContain("Example: our own break on Nov 9");
    expect(html).toContain("9m 48s");
    expect(html).toContain("data-example");
    expect(html).not.toContain("loops closed");
    expect(html).not.toMatch(/<span>\d+<span/);
  });
});
