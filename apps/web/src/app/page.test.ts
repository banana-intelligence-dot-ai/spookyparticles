/**
 * The homepage renders the tally, count, and closed-loop strip in the server HTML.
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

/** Totals always span the full feed, even for the closed-loop query. */
const serverFeed = (fixes: PublicFix[], closedOnly = false): Feed => {
  const closed = fixes.filter((f) => f.agent && f.checked);
  const rows = closedOnly ? closed : fixes;
  const limit = closedOnly ? 3 : 25;
  return { fixed: fixes.length, loopClosed: closed.length, medianMinutes: 40, since: "2026-11-10T00:00:00.000Z", fixes: rows.slice(0, limit), more: rows.length > limit, checkedAt: "2026-12-09T12:00:00.000Z" };
};

const render = async () => renderToStaticMarkup(await Landing());
const visibleRows = (html: string) => html.split('id="fix-list"')[0].match(/class="fix-row"/g)?.length ?? 0;

// Braces matter: a returned function is run by vitest as a cleanup hook.
beforeEach(() => {
  mocks.publicFeed.mockReset();
});

describe("strip-min-3-loopclosed", () => {
  it("shows the newest 3 same-kind closed loops as one counted row", async () => {
    const fixes = hundred(22);
    expect(fixes.filter((f) => f.agent && f.checked)).toHaveLength(22);
    mocks.publicFeed.mockResolvedValue(serverFeed(fixes));
    const html = await render();
    expect(visibleRows(html)).toBe(1);
    expect(mocks.publicFeed).toHaveBeenCalledTimes(1);
    const newest3 = fixes.filter((f) => f.agent && f.checked).slice(0, 3);
    expect(html).toContain(`dateTime="${newest3[0].at}"`);
    expect(html).toContain("×3");
    expect(html.match(/class="fix-pair" data-checked/g)).toHaveLength(1);
    expect(html).not.toContain("data-example");
  });

  it("counts all 3 when only 3 same-kind loops closed", async () => {
    const fixes = hundred(3);
    mocks.publicFeed.mockResolvedValueOnce(serverFeed(fixes)).mockResolvedValueOnce(serverFeed(fixes, true));
    const html = await render();
    expect(visibleRows(html)).toBe(1);
    expect(html).toContain("×3");
  });
});

describe("the recent feed and closed-loop query", () => {
  it("uses the full recent feed for the tally and queries older closed loops when needed", async () => {
    const recent = Array.from({ length: 25 }, (_, i) => ({ ...fix(125 - i, false), what: i < 6 ? "Deploy failed" : "Scheduled job went quiet" }));
    const rows = [...recent, ...hundred(22)];
    mocks.publicFeed.mockResolvedValueOnce(serverFeed(rows)).mockResolvedValueOnce(serverFeed(rows, true));
    const html = await render();
    expect(mocks.publicFeed).toHaveBeenCalledTimes(2);
    expect(mocks.publicFeed).toHaveBeenNthCalledWith(1, { limit: 25 });
    expect(mocks.publicFeed).toHaveBeenNthCalledWith(2, { loop: "closed", limit: 3 });
    expect(html).toContain('aria-label="Quiet jobs: 19/25"');
    expect(visibleRows(html)).toBe(1);
    expect(html).toContain("×3");
    expect(/data-loop-chip="true">(\d+) fix(?:es)?<\/span>/.exec(html)?.[1]).toBe("22");
    expect(/tabular-nums">(\d+)<\/span> fix(?:es)? since/.exec(html)?.[1]).toBe("22");
  });
});

describe("ssr-has-count", () => {
  it("has the count and the sentence in the raw server HTML", async () => {
    mocks.publicFeed.mockResolvedValue(serverFeed(hundred(22)));
    const html = await render();
    expect(html).toContain("fixes since");
    expect(html).toMatch(/tabular-nums">22<\/span> fixes since Nov 10/);
  });
});

describe("ssr-query-fails", () => {
  it("keeps the watcher and drops the entire closed-loop block and its nav link", async () => {
    mocks.publicFeed.mockImplementation(() => {
      throw new Error("db down");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const html = await render();
    expect(html).not.toContain("live-fixes");
    expect(html).not.toContain("data-example");
    expect(html).toContain('id="watch-interval"');
    expect(html.split('<ol class="watch ')[1].split("</ol>")[0]).not.toMatch(/fixed in|checked live/);
    expect(html).not.toContain("watch-card");
    expect(html).not.toContain("Quiet jobs");
    expect(html).not.toContain("fixes since");
    expect(html).not.toMatch(/<span>\d+<span/);
  });
});

describe("watch visuals", () => {
  it("shows deploy cards only from a closed loop, the same set as the strip", async () => {
    const open = { ...fix(48, false), what: "Deploy failed" };
    mocks.publicFeed.mockResolvedValue(serverFeed([open]));
    const none = (await render()).split('<ol class="watch ')[1].split("</ol>")[0];
    expect(none).not.toContain("watch-card");
    const closed = { ...fix(47, true), what: "Deploy failed" };
    mocks.publicFeed.mockResolvedValue(serverFeed([open, closed]));
    const watch = (await render()).split('<ol class="watch ')[1].split("</ol>")[0];
    expect(watch.match(/watch-card/g)).toHaveLength(2);
    expect(watch).toContain("Deploy failed");
    expect(watch).toContain(">Production<");
    expect(watch).toContain("Fix live ·");
  });

  it("colors each job bar by its own fix: quiet is amber, anything else gray, in feed order", async () => {
    const quiet = (n: number) => fix(n, true);
    const deploy = { ...fix(2, true), what: "Deploy failed" };
    mocks.publicFeed.mockResolvedValue(serverFeed([quiet(3), deploy, quiet(1)]));
    const watch = (await render()).split('<ol class="watch ')[1].split("</ol>")[0];
    const phone = watch.match(/<svg[^>]*watch-phone[^>]*>(.*?)<\/svg>/)![1];
    expect([...phone.matchAll(/<rect[^>]*fill="var\(--(amber|fg-3)\)"/g)].map((m) => m[1])).toEqual(["amber", "fg-3", "amber"]);
    // One bracket per run of quiet bars, so the two separated quiet bars get two.
    expect(phone.match(/<path /g)).toHaveLength(2);
  });

  it("shows the latest matching event per visual and omits unsupported kinds", async () => {
    const deploy = { ...fix(48, true), what: "Deploy failed" };
    const recent = [
      { ...fix(50, false), what: "Deploy failed" },
      { ...fix(49, false), minutes: 501 },
      deploy,
      fix(40, true),
      { ...fix(60, true), what: "Project check failed" },
    ];
    mocks.publicFeed.mockResolvedValue(serverFeed(recent));
    const watch = (await render()).split('<ol class="watch ')[1].split("</ol>")[0];
    expect(watch).not.toMatch(/149449c|d0c7f6c|WorkflowBuildError|22:40:43/);
    const rows = watch.split("</li>").slice(0, -1);
    expect(rows).toHaveLength(6);
    expect(rows[0]).toContain(">quiet jobs</span>");
    expect(rows[0]).toContain(">other fixes</span>");
    expect(rows[5]).toContain(">Backup runs</h3>");
    expect(rows[2]).toContain("caught Nov 11 22:52 UTC"); // the newest closed Deploy failed (fix 48), not the newer open one
    expect(rows[3]).toContain("Fix live · Nov 12 00:00 UTC");
    // Push checks draws from the newest closed Deploy failed (fix 48), never from the newer closed Project check failed (fix 60, Nov 12 12:00).
    expect(rows[3]).not.toContain("Nov 12 12:00");
    // The jobs caption says what the bars count: quiet jobs among the newest fixes, then the latest closed one.
    expect(rows[0]).toMatch(/\d+ of \d+ were <span class="watch-kind">quiet jobs<\/span>, latest fixed in \d/);
    const proofs = rows.map((row, index) => {
      expect(row).toContain("<figure");
      const captions = [...row.matchAll(/<figcaption[^>]*>(.*?)<\/figcaption>/g)];
      expect(captions).toHaveLength(1);
      const proof = captions[0][1].replace(/<[^>]+>/g, "").trim();
      if (index > 0) expect(proof.split(/\s+/).length).toBeLessThanOrEqual(6); // row 0 is the jobs count sentence
      return proof;
    });
    expect(proofs).toMatchInlineSnapshot(`
      [
        "2 of 5 were quiet jobs, latest fixed in 1h",
        "Alert after grace",
        "Nov 12, fixed in 1h 8m",
        "Nov 12 · checked live",
        "Days until expiry",
        "Starts backup workflow, if set up",
      ]
    `);
  });
});
