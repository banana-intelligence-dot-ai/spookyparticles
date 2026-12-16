"use client";
/**
 * The live fix feed: the count in the top bar and the list of every fix below the trace. Reads
 * the public, anonymized feed (/api/v1/public/fixes) and refreshes every minute; the list pages
 * back through the same feed with a time and id cursor until it has every fix.
 */
import { useEffect, useId, useState, type CSSProperties } from "react";
import type { PublicFix } from "@/lib/public-fixes";
import { isClosedLoop, newestFirst, RECENT_FIXES, STRIP_ROWS, stripRows } from "./feed-window";

export type { PublicFix };
export type Feed = { fixed: number; loopClosed?: number; medianMinutes: number | null; since: string | null; fixes: PublicFix[]; more: boolean; checkedAt: string };

export { isClosedLoop, STRIP_ROWS, stripRows };

/** 1 fix, 2 fixes. */
export const fixesWord = (n: number) => (n === 1 ? "fix" : "fixes");

/** 1 break, 2 breaks. */
const breaksWord = (n: number) => (n === 1 ? "break" : "breaks");

/** The one closed-loop number. The top bar and the strip both read it. The feed counts every account; the rows are the fallback. */
export function closedLoopCount(feed: Feed | null, rows: PublicFix[] = []): number {
  if (!feed) return 0;
  return feed.loopClosed ?? (rows.length ? rows : feed.fixes).filter(isClosedLoop).length;
}

const REFRESH_MS = 60_000;
/** The feed's largest page. */
const PAGE = 50;
const REQUEST_TIMEOUT_MS = 8_000;

export function mergeFixes(...lists: PublicFix[][]): PublicFix[] {
  const fixes = new Map<string, PublicFix>();
  for (const fix of lists.flat()) fixes.set(fix.id, fix);
  return [...fixes.values()].sort(newestFirst);
}


type Shared = {
  feed: Feed | null;
  recent: Feed | null;
  all: PublicFix[];
  /** The newest closed loops, from the server's own closed-loop query. The paged list never builds it. */
  strip: PublicFix[];
  complete: boolean;
  loading: boolean;
  failed: boolean;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
};
const shared: Shared = { feed: null, recent: null, all: [], strip: [], complete: false, loading: false, failed: false, subs: new Set(), timer: null };
/** Test hook: the shared feed state as it stands. */
export const readSharedFeed = () => shared;
const emit = () => shared.subs.forEach((s) => s());

type Cursor = { at: string; id: string };

async function page(before?: Cursor, loop?: "closed"): Promise<Feed | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const q = new URLSearchParams(loop ? { loop, limit: String(STRIP_ROWS) } : { limit: String(PAGE) });
    if (before) {
      q.set("before", before.at);
      q.set("beforeId", before.id);
    }
    const r = await fetch(`/api/v1/public/fixes?${q}`, { signal: controller.signal, cache: "no-store" });
    return r.ok ? ((await r.json()) as Feed) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/** Reads the closed-loop strip and count, then pages the full list. Exported for tests. */
export async function loadFeed() {
  if (shared.loading) return;
  shared.loading = true;
  emit();
  let feed: Feed | null = null;
  let rows: PublicFix[] = [];
  let before: Cursor | undefined;
  let closed: Feed | null = null;
  try {
    // Use the closed-loop query for the preview, falling back to a complete read below.
    closed = await page(undefined, "closed");
    if (closed) {
      shared.strip = stripRows(closed.fixes);
      shared.feed = closed;
      if (!shared.complete) {
        shared.all = mergeFixes(shared.all, shared.strip);
      }
      emit();
    }
    while (true) {
      const next = await page(before);
      if (!next) break;
      if (!before) {
        shared.recent = next;
        emit();
      }
      feed ??= next;
      rows = mergeFixes(rows, next.fixes);
      if (!next.more) {
        // The count stays the closed-loop read's; the paged list only supplies the rows.
        shared.feed = closed ?? feed;
        if (!closed) shared.strip = stripRows(rows);
        shared.all = rows;
        shared.complete = true;
        shared.failed = false;
        return;
      }
      const oldest = next.fixes.at(-1);
      if (!oldest) break;
      before = { at: oldest.at, id: oldest.id };
    }
    shared.failed = !closed;
  } catch {
    shared.failed = !closed;
  } finally {
    shared.loading = false;
    emit();
  }
}

/**
 * The shared feed. `seed` is the server's own read (the newest closed loops and the totals), rendered in the first
 * HTML. A failed refresh keeps the last good feed visible while retrying.
 */
function useFeed(seed: Feed | null = null) {
  const [, bump] = useState(0);
  useEffect(() => {
    const sub = () => bump((n) => n + 1);
    shared.subs.add(sub);
    if (!shared.timer) {
      void loadFeed();
      shared.timer = setInterval(() => void loadFeed(), REFRESH_MS);
    }
    return () => {
      shared.subs.delete(sub);
      if (!shared.subs.size && shared.timer) {
        clearInterval(shared.timer);
        shared.timer = null;
      }
    };
  }, []);
  if (!shared.feed && seed) return { recent: shared.recent, feed: shared.feed ?? seed, all: seed.fixes, strip: stripRows(seed.fixes), complete: true, updating: shared.loading || shared.failed, loading: shared.loading, failed: shared.failed };
  return { recent: shared.recent, feed: shared.feed ?? seed, all: shared.all, strip: shared.strip, complete: shared.complete, updating: shared.loading || shared.failed, loading: shared.loading, failed: shared.failed };
}

export function took(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  if (minutes >= 24 * 60) {
    const d = Math.floor(minutes / 1440);
    const dh = Math.floor((minutes % 1440) / 60);
    return dh ? `${d} d ${dh} h` : `${d} d`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export const shortDate = (iso: string) => {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? dateFormat.format(at) : null;
};
const stamp = (iso: string) => {
  const date = shortDate(iso);
  return date ? `${date} ${new Date(iso).toISOString().slice(11, 16)}` : null;
};

export function feedSummary(feed: Feed, fixes: PublicFix[], updating: boolean): string {
  const latest = fixes.find((fix) => formatFixRow(fix)) ?? feed.fixes.find((fix) => formatFixRow(fix));
  const latestRow = latest ? formatFixRow(latest) : null;
  const count = updating ? `Last known count: ${feed.fixed}` : `Count: ${feed.fixed}`;
  const freshness = updating ? " Updating." : "";
  const latestWords = latest && latestRow
    ? ` Latest fix: ${latest.what}, caught ${shortDate(latestRow.caughtAt)}, fixed in ${took(latest.minutes)}.`
    : "";
  const median = feed.medianMinutes === null ? "" : ` Half were fixed within ${took(feed.medianMinutes)}.`;
  const loaded = fixes.length < feed.fixed ? ` Showing ${fixes.length} of ${feed.fixed}.` : "";
  return `${count} breaks fixed after an alert since ${shortDate(feed.since ?? feed.checkedAt)}.${freshness}${latestWords}${median}${loaded}`;
}

/** The pair, small: a red catch, the hairline, a green fix. The trace's glyph wherever a fix is counted. */
export function PairGlyph() {
  return (
    <svg aria-hidden width="20" height="8" viewBox="0 0 20 8" className="pair-glyph">
      <circle cx="3.5" cy="4" r="2.5" fill="var(--red)" />
      <line x1="6" y1="4" x2="14" y2="4" stroke="currentColor" strokeOpacity="0.45" />
      <circle cx="16.5" cy="4" r="2.5" fill="var(--live)" />
    </svg>
  );
}

/** Top bar view: the closed-loop number, only once there is one. */
export function LiveCountView({ feed, rows = [] }: { feed: Feed | null; rows?: PublicFix[] }) {
  const closed = closedLoopCount(feed, rows);
  if (!feed || closed < 1) return null;
  return (
    <a
      href="#live-fixes"
      aria-label={`${closed} ${fixesWord(closed)} since ${shortDate(feed.since ?? feed.checkedAt)}. An agent got the alert and a live check confirmed the fix.`}
      className="ml-auto inline-flex min-h-11 items-center gap-2 whitespace-nowrap font-mono max-[400px]:gap-1 max-[400px]:tracking-tighter text-t1 text-fg-2 tabular-nums hover:text-fg"
    >
      <PairGlyph />
      <span data-loop-chip>{`${closed} ${fixesWord(closed)}`}</span>
    </a>
  );
}

/** Top bar: one quiet live number. */
export function LiveCount({ initial = null }: { initial?: Feed | null }) {
  const { feed, all, strip } = useFeed(initial);
  if (!strip.length) return null;
  return <LiveCountView feed={feed} rows={all} />;
}

/** Use the unfiltered server page until the shared read has paged through older kinds. */
export function useWatchFixes(initial: Feed | null) {
  const { recent, all, complete } = useFeed();
  if (complete) return all;
  return [...(recent?.fixes ?? initial?.fixes ?? [])].sort(newestFirst);
}

export function JobTally({ rows }: { rows: PublicFix[] }) {
  const fixes = rows.slice(0, RECENT_FIXES);
  // The caption names the newest closed loop of this kind, the same source as the strip (isClosedLoop).
  const latest = rows.find((f) => f.what === "Scheduled job went quiet" && isClosedLoop(f) && shortDate(f.at) !== null);
  const latestDate = latest ? shortDate(latest.at) : null;
  if (!fixes.length) {
    // The actual watcher schedule, never placeholder fixes.
    return (
      <figure>
        <div className="watch-box"><svg className="watch-art h-12 w-full" viewBox="0 0 360 48" preserveAspectRatio="none" aria-hidden>
          <defs>
            <pattern id="watch-interval" width="30" height="48" patternUnits="userSpaceOnUse">
              <path d="M0 32H11V8H19V32H30" fill="none" stroke="var(--fg-3)" />
            </pattern>
          </defs>
          <rect width="360" height="48" fill="url(#watch-interval)" />
        </svg></div>
      </figure>
    );
  }
  const isQuiet = (f: PublicFix) => f.what === "Scheduled job went quiet";
  const quiet = fixes.filter(isQuiet).length;
  // Each bar is its own fix: amber for a quiet job, gray for any other kind, in feed order. The bracket marks each run of quiet bars.
  const runs: [number, number][] = [];
  fixes.forEach((f, i) => {
    if (!isQuiet(f)) return;
    const last = runs.at(-1);
    if (last && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  });
  return (
    <figure>
      <div className="watch-box"><svg className="watch-art watch-wide h-12 w-full" viewBox={`0 0 ${RECENT_FIXES * 16} 48`} preserveAspectRatio="none" role="img" aria-label={`Quiet jobs: ${quiet}/${fixes.length}`}>
        {fixes.map((fix, i) => (
          <rect key={fix.id} x={i * 16 + 4} y="5" width="8" height="28" rx="1.5" fill={isQuiet(fix) ? "var(--amber)" : "var(--fg-3)"} />
        ))}
        {runs.map(([s, e]) => <path key={s} d={`M${s * 16 + 4} 38v5h${(e - s) * 16 + 8}v-5`} fill="none" stroke="var(--amber)" opacity=".65" />)}
      </svg>
      <svg className="watch-art watch-phone" width={fixes.length * 20 - 8} height="52" viewBox={`0 0 ${fixes.length * 20 - 8} 52`} preserveAspectRatio="none" role="img" aria-label={`Quiet jobs: ${quiet}/${fixes.length}`}>
        {fixes.map((fix, i) => (
          <rect key={fix.id} x={i * 20} y="0" width="12" height="40" rx="2" fill={isQuiet(fix) ? "var(--amber)" : "var(--fg-3)"} />
        ))}
        {runs.map(([s, e]) => <path key={s} d={`M${s * 20} 46v5h${(e - s) * 20 + 12}v-5`} fill="none" stroke="var(--amber)" opacity=".65" />)}
      </svg></div>
      <div className="watch-wide flex gap-4 font-mono text-label text-code">
        <span className="before:mr-1.5 before:inline-block before:h-2.5 before:w-1.5 before:bg-amber">quiet jobs</span>
        <span className="before:mr-1.5 before:inline-block before:h-2.5 before:w-1.5 before:bg-fg-3">other fixes</span>
      </div>
      <figcaption>
        {quiet} of {fixes.length} {quiet === 1 ? "was a" : "were"} <span className="watch-kind">quiet {quiet === 1 ? "job" : "jobs"}</span>{latest && latestDate ? <>, latest fixed in {waitLabel(latest.minutes)}</> : null}
      </figcaption>
    </figure>
  );
}

/** Scale the visible waits together, including waits beyond a week. */
function logScale(rows: PublicFix[]) {
  let min = Infinity;
  let max = -Infinity;
  for (const row of rows) {
    const log = Math.log(Math.max(1, row.minutes));
    min = Math.min(min, log);
    max = Math.max(max, log);
  }
  return (minutes: number) => max === min ? 1 : (Math.log(Math.max(1, minutes)) - min) / (max - min);
}

/** The wait in the trace's own units, tight and mono: 20m, 1h 9m, 15d 3h. */
export function waitLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return hours ? `${days}d ${hours}h` : `${days}d`;
}

export function formatFixRow(fix: PublicFix) {
  const fixed = stamp(fix.at);
  if (!fixed) return null;
  const caughtMs = Date.parse(fix.at) - fix.minutes * 60_000;
  if (!Number.isFinite(caughtMs)) return null;
  const caughtAt = new Date(caughtMs).toISOString();
  const caught = stamp(caughtAt);
  const date = shortDate(fix.at);
  if (!caught || !date) return null;
  return {
    caughtAt,
    caught,
    fixed,
    label: `${waitLabel(fix.minutes)} to fix`,
  };
}

export type CollapsedFixRow = { fix: PublicFix; count: number };

/** Collapse a run of the same kind without changing its newest row or crossing another kind. */
export function collapseFixRows(rows: PublicFix[]): CollapsedFixRow[] {
  return rows.reduce<CollapsedFixRow[]>((groups, fix) => {
    const last = groups.at(-1);
    if (last?.fix.what === fix.what) last.count += 1;
    else groups.push({ fix, count: 1 });
    return groups;
  }, []);
}

function FixRow({ fix, count, length, preview = false }: CollapsedFixRow & { length: number; preview?: boolean }) {
  const row = formatFixRow(fix);
  if (!row) return null;
  const status = [fix.agent && "An agent got it", fix.checked && "Spooky checked it live"].filter(Boolean).join(". ");
  return (
    <li className="fix-row" data-fix-count={count} data-reveal={preview || undefined}>
      <span className="fix-what">{count > 1 && fix.what === "Deploy failed" ? `${count} ${count === 1 ? "deploy" : "deploys"} failed` : fix.what}{count > 1 && fix.what !== "Deploy failed" ? <span className="font-mono text-fg-2"> ×{count}</span> : null}</span>
      <span className="fix-at">{row.label}</span>
      <span
        className="fix-pair"
        data-checked={fix.checked ? "" : undefined}
        style={{ "--len": length.toFixed(4) } as CSSProperties}
        role={status ? "img" : undefined}
        aria-label={status || undefined}
      >
        {!preview && fix.agent ? <span className="fix-agent" /> : null}
      </span>
      <span className="fix-times">
        <time dateTime={row.caughtAt}>caught {row.caught}</time>
        <time dateTime={fix.at}>fixed {row.fixed} UTC</time>
      </span>
    </li>
  );
}

export type LiveFixesState = { feed: Feed | null; all: PublicFix[]; strip?: PublicFix[]; complete: boolean; updating: boolean; loading: boolean; failed: boolean };

/**
 * The fixes that closed the loop (an agent got it, Spooky checked it live), newest three.
 * Every other fix is represented behind "List every fix". With no verified rows the whole section disappears.
 */
export function LiveFixesView({ feed, all, strip, complete, updating, loading }: LiveFixesState) {
  const [listOpen, setListOpen] = useState(false);
  const summaryId = useId();
  const closed = closedLoopCount(feed, all);
  const top = stripRows(strip ?? all).filter((fix) => formatFixRow(fix) !== null);
  if (!feed || closed < 1 || !top.length) return null;
  const shown = new Set(top.map((f) => f.id));
  const rest = all.filter((f) => !shown.has(f.id) && formatFixRow(f) !== null).sort(newestFirst);
  const topRows = collapseFixRows(top);
  const restRows = collapseFixRows(rest);
  const fullScale = logScale([...topRows, ...restRows].map(({ fix }) => fix));
  const scale = listOpen ? fullScale : logScale(topRows.map(({ fix }) => fix));

  return (
    <section id="live-fixes" aria-labelledby="fixes-h" className="since wrap">
      <h2 id="fixes-h" className="since-h" data-reveal>
        <span className="font-mono tabular-nums">{closed}</span>{` ${fixesWord(closed)} since ${shortDate(feed.since ?? feed.checkedAt)}.`}
      </h2>
      <p className="since-sub" data-reveal>
        <span className="font-mono tabular-nums">{feed.fixed}</span>{"\u00a0"}{breaksWord(feed.fixed)} fixed after an alert
        {feed.medianMinutes !== null && <>, median <span className="font-mono">{waitLabel(feed.medianMinutes)}</span></>}; <span className="font-mono tabular-nums">{closed}</span>{"\u00a0"}reached an agent and a live check.
      </p>
      <p
        className="fix-legend"
        role="img"
        aria-label={`Legend: red dot, caught. ${listOpen ? "Hollow mark, an agent got it. " : ""}Green ring, checked live.`}
      >
        <span><span className="leg leg-caught" aria-hidden />caught</span>
        {listOpen && <span><span className="leg leg-agent" aria-hidden />agent got it</span>}
        <span><span className="leg leg-checked" aria-hidden />checked live</span>
      </p>
      <p hidden id={summaryId}>
        {feedSummary(feed, all, updating)} The feed is anonymous: a time, the kind of break, and how long the fix took.
      </p>
      <div
        role="group"
        tabIndex={0}
        aria-label="Fix feed summary"
        aria-describedby={summaryId}
        aria-busy={loading}
        className="mt-6 min-[821px]:mt-14"
      >
        <ol className="fix-list" aria-label="Newest closed loops">
          {topRows.map(({ fix, count }) => (
            <FixRow key={fix.id} fix={fix} count={count} length={scale(fix.minutes)} preview />
          ))}
        </ol>
        {rest.length ? (
          <>
            <button
              type="button"
              aria-expanded={listOpen}
              aria-controls="fix-list"
              onClick={() => setListOpen((open) => !open)}
              className="fix-more"
            >
              {listOpen ? "Show fewer" : "List every fix"}
              <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className={listOpen ? "rotate-180" : undefined}>
                <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </button>
            <ol id="fix-list" hidden={!listOpen} className="fix-list" aria-label="Every other fix">
              {restRows.map(({ fix, count }) => (
                <FixRow key={fix.id} fix={fix} count={count} length={fullScale(fix.minutes)} />
              ))}
            </ol>
          </>
        ) : null}
        {!complete ? <p className="strip-status">Showing {all.length} of {feed.fixed}. Updating.</p> : null}
      </div>
    </section>
  );
}

/** The homepage strip, from the live feed. */
export function LiveFixes({ initial = null }: { initial?: Feed | null }) {
  return <LiveFixesView {...useFeed(initial)} />;
}
