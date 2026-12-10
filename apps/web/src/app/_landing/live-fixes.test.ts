import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { closedLoopCount, feedSummary, LiveCountView, LiveFixesView, loadFeed, mergeFixes, readSharedFeed, STRIP_ROWS, stripRows, took, type Feed, type PublicFix } from "./live-fixes";

describe("the fix strip", () => {
  it("merges pages without duplicates, newest first", () => {
    const a = { id: "a", at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 };
    const b = { id: "b", at: "2026-12-07T10:00:00Z", what: "Deploy failed", minutes: 12 };
    expect(mergeFixes([b, a], [a])).toEqual([a, b]);
  });

  it("keeps distinct feed rows with the same public details", () => {
    const details = { at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 };
    const a = { id: "account-a-fix", ...details };
    const b = { id: "account-b-fix", ...details };
    expect(mergeFixes([a], [b])).toEqual([a, b]);
  });

  it("labels retained data as updating and summarizes the latest fix", () => {
    const feed = {
      fixed: 2,
      medianMinutes: 9,
      since: "2026-12-07T10:00:00Z",
      checkedAt: "2026-12-08T10:00:00Z",
      more: false,
      fixes: [
        { id: "latest", at: "2026-12-08T10:00:00Z", what: "Deploy failed", minutes: 9 },
        { id: "older", at: "2026-12-07T10:00:00Z", what: "Scheduled job went quiet", minutes: 12 },
      ],
    };
    expect(feedSummary(feed, feed.fixes, true)).toContain("Last known count: 2");
    expect(feedSummary(feed, feed.fixes, true)).toContain("Updating.");
    expect(feedSummary(feed, feed.fixes, true)).toContain("Latest fix: Deploy failed");
  });

  it("says time to fix in plain units", () => {
    expect(took(81)).toBe("1 h 21 min");
    expect(took(1500)).toBe("1 d 1 h");
  });
});

const row = (n: number, kind: "agent" | "check" | "both" | "neither"): PublicFix => ({
  id: `f${n}`,
  at: `2026-12-${String(10 - Math.floor(n / 10)).padStart(2, "0")}T${String(n % 24).padStart(2, "0")}:00:00.000Z`,
  what: "Scheduled job went quiet",
  minutes: 20 + n,
  ...(kind === "agent" || kind === "both" ? { agent: true as const } : {}),
  ...(kind === "check" || kind === "both" ? { checked: true as const } : {}),
});

const feedOf = (fixes: PublicFix[], loopClosed?: number): Feed => ({
  fixed: fixes.length,
  ...(loopClosed === undefined ? {} : { loopClosed }),
  medianMinutes: 20,
  since: "2026-11-10T00:00:00.000Z",
  fixes,
  more: false,
  checkedAt: "2026-12-09T12:00:00.000Z",
});

const state = (feed: Feed | null, all: PublicFix[]) => ({ feed, all, complete: true, updating: false, loading: false, failed: false });
const headerNumber = (html: string) => /data-loop-chip="true">(\d+)<span/.exec(html)?.[1];
const stripNumber = (html: string) => /tabular-nums">(\d+)<\/span> loops closed/.exec(html)?.[1];

describe("closed-loop-count-single-source", () => {
  const mix = [row(1, "agent"), row(2, "check"), row(3, "both"), row(4, "neither"), row(5, "both"), row(6, "agent"), ...Array.from({ length: 5 }, (_, i) => row(30 + i, "both"))];

  it("counts only fixes with an agent and a live check", () => {
    expect(closedLoopCount(feedOf(mix), mix)).toBe(7);
    expect(closedLoopCount(null)).toBe(0);
  });

  it("shows the same number in the top bar and the strip, from the feed's count or from the rows", () => {
    for (const feed of [feedOf(mix, 7), feedOf(mix)]) {
      const bar = renderToStaticMarkup(createElement(LiveCountView, { feed, rows: mix }));
      const strip = renderToStaticMarkup(createElement(LiveFixesView, state(feed, mix)));
      expect(headerNumber(bar)).toBe("7");
      expect(stripNumber(strip)).toBe("7");
    }
  });
});

describe("the strip leads with the closed loop", () => {
  const many = Array.from({ length: 8 }, (_, i) => row(i + 1, "both"));
  const other = [row(20, "agent"), row(21, "neither")];
  const all = mergeFixes(many, other);

  it("shows at most five closed-loop rows, newest first", () => {
    const top = stripRows(all);
    expect(top).toHaveLength(STRIP_ROWS);
    expect(top.every((f) => f.agent && f.checked)).toBe(true);
    expect(top.map((f) => f.at)).toEqual([...top.map((f) => f.at)].sort().reverse());
  });

  it("puts every other fix behind one List every fix button, with no fix twice", () => {
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(all, 8), all)));
    expect(html.match(/List every fix/g)).toHaveLength(1);
    expect(html.match(/class="fix-row"/g)).toHaveLength(all.length);
    const [shown, hidden] = html.split('id="fix-list"');
    expect(shown.match(/class="fix-row"/g)).toHaveLength(STRIP_ROWS);
    expect(hidden.match(/class="fix-row"/g)).toHaveLength(all.length - STRIP_ROWS);
  });
});

describe("closed-loop-empty-state", () => {
  const none = [row(1, "agent"), row(2, "check"), row(3, "neither")];

  it("shows no number and no broken strip when no fix closed the loop", () => {
    const feed = feedOf(none, 0);
    expect(renderToStaticMarkup(createElement(LiveCountView, { feed, rows: none }))).toBe("");
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feed, none)));
    expect(html).toContain("Nothing to show yet");
    expect(html).toContain(">Live fixes<");
    expect(stripNumber(html)).toBeUndefined();
    expect(html).not.toMatch(/tabular-nums">0</);
    expect(html).not.toContain("NaN");
    expect(html.split('id="fix-list"')[0]).not.toContain('class="fix-row"');
  });

  it("is calm with an empty feed and with no feed", () => {
    expect(renderToStaticMarkup(createElement(LiveFixesView, state(feedOf([], 0), [])))).toContain("Nothing to show yet");
    expect(renderToStaticMarkup(createElement(LiveFixesView, state(null, [])))).not.toContain(">0<");
  });
});

describe("list-every-fix-unchanged", () => {
  it("keeps every fix, closed or not, behind List every fix once the full list is loaded", () => {
    const closed = Array.from({ length: 6 }, (_, i) => row(i + 1, "both"));
    const others = [row(20, "agent"), row(21, "check"), row(22, "neither")];
    const all = mergeFixes(closed, others);
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(all, 6), all)));
    const hidden = html.split('id="fix-list"')[1];
    for (const f of others) expect(hidden).toContain(`dateTime="${f.at}"`);
    expect(html.match(/class="fix-row"/g)).toHaveLength(all.length);
  });
});

describe("the example when there is no feed", () => {
  it("is labelled, built from the trace, and has no loops-closed number", () => {
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(null, [])));
    expect(html).toContain("Example: our own break on Nov 9");
    expect(html).toContain("9m 48s");
    expect(html).not.toContain("loops closed");
    expect(renderToStaticMarkup(createElement(LiveCountView, { feed: null }))).toBe("");
  });
});

describe("the strip comes from the closed-loop read, not the paged list", () => {
  it("renders five rows when the paged list's older rows carry no flags", () => {
    const seed = Array.from({ length: 5 }, (_, i) => row(i + 1, "both"));
    const older = Array.from({ length: 20 }, (_, i) => row(40 + i, "neither"));
    const all = mergeFixes(older);
    // The paged list holds only unflagged older rows; the strip is the server's closed-loop read.
    const html = renderToStaticMarkup(createElement(LiveFixesView, { ...state(feedOf(all, 22), older), strip: seed }));
    const [shown] = html.split('id="fix-list"');
    expect(shown.match(/class="fix-row"/g)).toHaveLength(5);
    expect(stripNumber(html)).toBe("22");
  });
});

describe("the count after paging finishes", () => {
  it("stays the closed-loop read's number, not the unfiltered page's", async () => {
    const closedRows = Array.from({ length: 5 }, (_, i) => row(i + 1, "both"));
    const older = Array.from({ length: 20 }, (_, i) => row(40 + i, "neither"));
    const closedFeed = { ...feedOf(closedRows, 22), fixed: 25 };
    const pagedFeed = { ...feedOf(older, 3), fixed: 25 };
    vi.stubGlobal("fetch", async (url: string) => ({ ok: true, json: async () => (url.includes("loop=closed") ? closedFeed : pagedFeed) }));
    try {
      await loadFeed();
    } finally {
      vi.unstubAllGlobals();
    }
    const shared = readSharedFeed();
    expect(shared.complete).toBe(true);
    expect(shared.feed?.loopClosed).toBe(22);
    expect(closedLoopCount(shared.feed, shared.all)).toBe(22);
    expect(shared.strip).toHaveLength(5);
  });
});
