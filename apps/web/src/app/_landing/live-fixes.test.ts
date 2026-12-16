import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { closedLoopCount, collapseFixRows, feedSummary, formatFixRow, LiveCount, LiveCountView, LiveFixes, LiveFixesView, loadFeed, mergeFixes, readSharedFeed, shortDate, STRIP_ROWS, stripRows, took, waitLabel, type Feed, type PublicFix } from "./live-fixes";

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

  it("uses compact spaced durations and drops minutes past a day", () => {
    expect(waitLabel(26)).toBe("26m");
    expect(waitLabel(501)).toBe("8h 21m");
    expect(waitLabel(1641)).toBe("1d 3h");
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
const headerNumber = (html: string) => /data-loop-chip="true">(\d+) fix(?:es)?<\/span>/.exec(html)?.[1];
const stripNumber = (html: string) => /tabular-nums">(\d+)<\/span> fix(?:es)? since/.exec(html)?.[1];

describe("closed-loop rows", () => {
  it("derives both UTC endpoints and the open interval from one record", () => {
    const fix = { ...row(1, "both"), at: "2026-12-10T14:00:00.000Z", minutes: 19 * 1440 };
    expect(formatFixRow(fix)).toEqual({
      caughtAt: "2026-11-21T14:00:00.000Z",
      caught: "Nov 21 14:00",
      fixed: "Dec 10 14:00",
      label: "Dec 10 · 19d to fix",
    });
    expect(formatFixRow({ ...fix, minutes: fix.minutes + 1 })).toMatchObject({
      caught: "Nov 21 13:59",
      label: "Dec 10 · 19d to fix",
    });
  });

  it("collapses consecutive fix kinds and keeps the latest item's times", () => {
    const latest = { ...row(1, "both"), at: "2026-12-10T14:00:00.000Z", what: "Deploy failed", minutes: 26 };
    const older = { ...row(2, "both"), at: "2026-12-10T13:00:00.000Z", what: "Deploy failed", minutes: 40 };
    const quiet = { ...row(3, "both"), at: "2026-12-10T12:00:00.000Z", what: "Scheduled job went quiet" };
    const separate = { ...row(4, "both"), at: "2026-12-10T11:00:00.000Z", what: "Deploy failed" };

    expect(collapseFixRows([latest, older, quiet, separate])).toEqual([
      { fix: latest, count: 2 },
      { fix: quiet, count: 1 },
      { fix: separate, count: 1 },
    ]);
  });

  it("sorts before limiting and maps the visible log range to the full track", () => {
    const fixes = [1, 4, 3, 2].map((n) => ({ ...row(n, "both"), what: `Kind ${n}`, minutes: 10 ** n }));
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(fixes), fixes)));
    const [shown] = html.split('id="fix-list"');
    expect(stripRows(fixes).map((f) => f.id)).toEqual(["f4", "f3", "f2"]);
    expect([...shown.matchAll(/--len:([\d.]+)/g)].map((m) => Number(m[1]))).toEqual([1, 0.5, 0]);
  });

  it("gives equal durations a finite, equal width", () => {
    const fixes = [1, 2].map((n) => ({ ...row(n, "both"), what: `Kind ${n}`, minutes: 40 }));
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(fixes), fixes)));
    expect(html.match(/--len:1(?:\.0+)?"/g)).toHaveLength(2);
  });

  it("clamps zero-minute durations to a finite log scale", () => {
    const fixes = [
      { ...row(1, "both"), what: "Zero", minutes: 0 },
      { ...row(2, "both"), what: "Ten", minutes: 10 },
    ];
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(fixes), fixes)));
    expect(html).not.toContain("NaN");
    expect([...html.matchAll(/--len:([\d.]+)/g)].map((m) => Number(m[1]))).toEqual([1, 0]);
  });

  it("returns null for an invalid timestamp and skips that row", () => {
    const valid = { ...row(1, "both"), what: "Valid date" };
    const invalid = { ...row(2, "both"), at: "not-a-date", what: "Invalid date" };
    expect(shortDate(invalid.at)).toBeNull();
    expect(formatFixRow(invalid)).toBeNull();
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf([invalid, valid], 2), [invalid, valid])));
    expect(html).toContain(`dateTime="${valid.at}"`);
    expect(html).not.toContain(invalid.what);
    expect(html).not.toContain(invalid.at);
  });
});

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

  it("names the chart and describes the feed without repeating their text", () => {
    const feed = feedOf(all, 8);
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feed, all)));
    expect(html).toContain('role="img" aria-label="An agent got it. Spooky checked it live"');
    expect(html).toContain('aria-label="Fix feed summary"');
    const id = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    const description = `<p hidden="" id="${id}">${feedSummary(feed, all, false)} The feed is anonymous: a time, the kind of break, and how long the fix took.</p>`;
    expect(html).toContain(description);
    expect(html.replace(description, "").replace(/<[^>]+>/g, "")).not.toMatch(/An agent got it|Latest fix:/);
  });

  it("shows at most three closed-loop rows, newest first", () => {
    const top = stripRows(all);
    expect(top).toHaveLength(3);
    expect(top.every((f) => f.agent && f.checked)).toBe(true);
    expect(top.map((f) => f.at)).toEqual([...top.map((f) => f.at)].sort().reverse());
  });

  it("puts every other fix behind one List every fix button and counts each collapsed run", () => {
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(all, 8), all)));
    expect(html.match(/List every fix/g)).toHaveLength(1);
    const [shown, hidden] = html.split('id="fix-list"');
    expect(shown.match(/class="fix-row"/g)).toHaveLength(1);
    expect(shown).toContain("×3");
    expect(hidden.match(/class="fix-row"/g)).toHaveLength(1);
    expect(hidden).toContain(`×${all.length - STRIP_ROWS}`);
  });
});

describe("closed-loop-empty-state", () => {
  const none = [row(1, "agent"), row(2, "check"), row(3, "neither")];

  it("shows no number and no broken strip when no fix closed the loop", () => {
    const feed = feedOf(none, 0);
    expect(renderToStaticMarkup(createElement(LiveCountView, { feed, rows: none }))).toBe("");
    expect(renderToStaticMarkup(createElement(LiveFixesView, state(feed, none)))).toBe("");
  });

  it("leaves no section for an empty or missing feed", () => {
    const rows = [row(1, "both")];
    for (const props of [state(feedOf([], 0), []), state(null, [])]) {
      expect(renderToStaticMarkup(createElement(LiveFixesView, props))).toBe("");
    }
    expect(renderToStaticMarkup(createElement(LiveCountView, { feed: null }))).toBe("");
  });

  it("keeps the live headline and nav chip clear of refresh labels", () => {
    const rows = [row(1, "both"), row(2, "both")];
    const feed = feedOf(rows);
    const html = renderToStaticMarkup(createElement(LiveFixesView, { ...state(feed, rows), updating: true, loading: true }));
    expect(html).toMatch(/<h2[^>]*><span[^>]*>2<\/span> fixes since Nov 10\.<\/h2>/);
    const bar = renderToStaticMarkup(createElement(LiveCountView, { feed }));
    expect(bar).not.toMatch(/updating/i);
  });
});

describe("list-every-fix-unchanged", () => {
  it("keeps every fix kind, closed or not, behind List every fix once the full list is loaded", () => {
    const closed = Array.from({ length: 6 }, (_, i) => row(i + 1, "both"));
    const others = [
      { ...row(20, "agent"), what: "Deploy failed" },
      { ...row(21, "check"), what: "Project check failed" },
      { ...row(22, "neither"), what: "Site stopped answering" },
    ];
    const all = mergeFixes(closed, others);
    const html = renderToStaticMarkup(createElement(LiveFixesView, state(feedOf(all, 6), all)));
    const hidden = html.split('id="fix-list"')[1];
    for (const f of others) expect(hidden).toContain(`dateTime="${f.at}"`);
    expect(hidden).toContain("×3");
  });
});

describe("the strip comes from the closed-loop read, not the paged list", () => {
  it("represents three same-kind rows as one when the paged list's older rows carry no flags", () => {
    const seed = Array.from({ length: 5 }, (_, i) => row(i + 1, "both"));
    const older = Array.from({ length: 20 }, (_, i) => row(40 + i, "neither"));
    const all = mergeFixes(older);
    // The paged list holds only unflagged older rows; the strip is the server's closed-loop read.
    const html = renderToStaticMarkup(createElement(LiveFixesView, { ...state(feedOf(all, 22), older), strip: stripRows(seed) }));
    const [shown] = html.split('id="fix-list"');
    expect(shown.match(/class="fix-row"/g)).toHaveLength(1);
    expect(shown).toContain("×3");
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
    expect(shared.strip).toHaveLength(3);
  });
});

describe("feed refresh", () => {
  it("keeps seeded rows and the count when a refresh rejects", async () => {
    const initial = feedOf([row(1, "both")], 1);
    const current = readSharedFeed();
    Object.assign(current, { feed: null, recent: null, all: [], strip: [], complete: false, loading: false, failed: false });
    const fetch = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetch);
    try {
      await loadFeed();
      const strip = renderToStaticMarkup(createElement(LiveFixes, { initial }));
      expect(stripNumber(strip)).toBe("1");
      expect(strip).toContain(`dateTime="${initial.fixes[0].at}"`);
      expect(headerNumber(renderToStaticMarkup(createElement(LiveCount, { initial })))).toBe("1");
    } finally {
      vi.unstubAllGlobals();
      Object.assign(current, { feed: null, recent: null, all: [], strip: [], complete: false, loading: false, failed: false });
    }
  });
});
