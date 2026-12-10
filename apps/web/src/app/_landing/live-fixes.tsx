"use client";
/**
 * The live fix feed: the count in the top bar and the list of every fix below the trace. Reads
 * the public, anonymized feed (/api/v1/public/fixes) and refreshes every minute; the list pages
 * back through the same feed with a time and id cursor until it has every fix.
 */
import { useEffect, useState, type CSSProperties } from "react";
import { INCIDENT } from "./incident";
import { elapsed, TRACE } from "./trace-math";

export type PublicFix = { id: string; at: string; what: string; minutes: number; agent?: true; checked?: true };
export type Feed = { fixed: number; loopClosed?: number; medianMinutes: number | null; since: string | null; fixes: PublicFix[]; more: boolean; checkedAt: string };

/** A closed loop: an agent got it and Spooky checked it live. */
export const isClosedLoop = (fix: PublicFix) => Boolean(fix.agent && fix.checked);

/** The one closed-loop number. The top bar and the strip both read it. The feed counts every account; the rows are the fallback. */
export function closedLoopCount(feed: Feed | null, rows: PublicFix[] = []): number {
  if (!feed) return 0;
  return feed.loopClosed ?? (rows.length ? rows : feed.fixes).filter(isClosedLoop).length;
}

/** The most closed-loop rows the strip shows. */
export const STRIP_ROWS = 5;

/** The strip's rows: the newest closed-loop fixes, at most STRIP_ROWS. */
export const stripRows = (rows: PublicFix[]): PublicFix[] => rows.filter(isClosedLoop).slice(0, STRIP_ROWS);

const REFRESH_MS = 60_000;
/** The feed's largest page. */
const PAGE = 50;
const REQUEST_TIMEOUT_MS = 8_000;

export function mergeFixes(...lists: PublicFix[][]): PublicFix[] {
  const fixes = new Map<string, PublicFix>();
  for (const fix of lists.flat()) fixes.set(fix.id, fix);
  return [...fixes.values()].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}


type Shared = {
  feed: Feed | null;
  all: PublicFix[];
  /** The newest closed loops, from the server's own closed-loop query. The paged list never builds it. */
  strip: PublicFix[];
  complete: boolean;
  loading: boolean;
  failed: boolean;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
};
let shared: Shared = { feed: null, all: [], strip: [], complete: false, loading: false, failed: false, subs: new Set(), timer: null };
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
  shared.failed = false;
  emit();
  let feed: Feed | null = null;
  let rows: PublicFix[] = [];
  let before: Cursor | undefined;
  let closed: Feed | null = null;
  try {
    // The strip and the count come from the server's closed-loop query. A failed read keeps what is shown.
    closed = await page(undefined, "closed");
    if (closed) {
      shared.strip = stripRows(closed.fixes);
      if (!shared.complete) {
        shared.feed = closed;
        shared.all = mergeFixes(shared.all, shared.strip);
      }
      emit();
    }
    while (true) {
      const next = await page(before);
      if (!next) break;
      feed ??= next;
      rows = mergeFixes(rows, next.fixes);
      if (!next.more) {
        // The count stays the closed-loop read's; the paged list only supplies the rows.
        shared.feed = closed ?? feed;
        shared.all = rows;
        shared.complete = true;
        shared.failed = false;
        return;
      }
      const oldest = next.fixes.at(-1);
      if (!oldest) break;
      before = { at: oldest.at, id: oldest.id };
    }
    shared.failed = true;
  } catch {
    shared.failed = true;
  } finally {
    shared.loading = false;
    emit();
  }
}

/**
 * The shared feed. `seed` is the server's own read (the newest closed loops and the totals), rendered in the first
 * HTML; it stands in until the client's full read lands, and a failed refresh never replaces it with an error.
 */
function useFeed(seed: Feed | null = null): { feed: Feed | null; all: PublicFix[]; strip: PublicFix[]; complete: boolean; updating: boolean; loading: boolean; failed: boolean } {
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
  if (!shared.feed && seed) return { feed: seed, all: seed.fixes, strip: stripRows(seed.fixes), complete: true, updating: false, loading: false, failed: false };
  return { feed: shared.feed, all: shared.all, strip: shared.strip.length ? shared.strip : stripRows(shared.all), complete: shared.complete, updating: shared.loading || shared.failed, loading: shared.loading, failed: shared.failed };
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

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function feedSummary(feed: Feed, fixes: PublicFix[], updating: boolean): string {
  const latest = fixes[0] ?? feed.fixes[0];
  const count = updating ? `Last known count: ${feed.fixed}` : `Count: ${feed.fixed}`;
  const freshness = updating ? " Updating." : "";
  const latestWords = latest
    ? ` Latest fix: ${latest.what}, caught ${shortDate(new Date(Date.parse(latest.at) - latest.minutes * 60_000).toISOString())}, fixed in ${took(latest.minutes)}.`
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
export function LiveCountView({ feed, rows = [], updating = false }: { feed: Feed | null; rows?: PublicFix[]; updating?: boolean }) {
  const closed = closedLoopCount(feed, rows);
  if (!feed || closed < 1) return null;
  return (
    <a href="#live-fixes" className="ml-auto inline-flex min-h-11 items-center gap-2 whitespace-nowrap font-mono max-[400px]:tracking-tighter text-t1 text-fg-2 tabular-nums hover:text-fg">
      <PairGlyph />
      <span aria-hidden data-loop-chip>
        {closed}
        <span className="max-[400px]:hidden"> loops</span> closed
      </span>
      {updating ? <span className="text-fg-3">updating</span> : null}
      <span className="sr-only">{closed} loops closed since {shortDate(feed.since ?? feed.checkedAt)}: an agent got the alert and a live check confirmed the fix</span>
    </a>
  );
}

/** Top bar: one quiet live number. */
export function LiveCount({ initial = null }: { initial?: Feed | null }) {
  const { feed, all, updating } = useFeed(initial);
  return <LiveCountView feed={feed} rows={all} updating={updating} />;
}

/** The longest wait drawn: one week. A longer fix fills the hairline. */
const FLOOR = 7 * 1440;
const LOG_MAX = Math.log10(FLOOR);
const ly = (minutes: number) => Math.log10(Math.max(1, Math.min(minutes, FLOOR))) / LOG_MAX;

/** The wait in the trace's own units, tight and mono: 20m, 1h 9m, 15d 3h. */
export function waitLabel(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return minutes % 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : `${minutes / 60}h`;
  const h = Math.floor((minutes % 1440) / 60);
  return h ? `${Math.floor(minutes / 1440)}d ${h}h` : `${Math.floor(minutes / 1440)}d`;
}
const clock = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/**
 * One fix in the trace's own marks: when it was fixed in mono (the list's order), the break, then the
 * pair from red catch to green fix with the hairline as long as the wait (log scale, one week fills it).
 */
function FixRow({ fix }: { fix: PublicFix }) {
  const fixed = Date.parse(fix.at);
  return (
    <li className="fix-row">
      <time className="fix-at" dateTime={fix.at}>
        {day(fixed)} <span className="fix-clock">{clock(fixed)}</span>
      </time>
      <span className="fix-what">
        {fix.what}
        {fix.minutes >= 1440 ? <span className="fix-since"> caught {day(fixed - fix.minutes * 60_000)}</span> : null}
      </span>
      <span className="fix-pair" data-checked={fix.checked ? "" : undefined} style={{ "--len": ly(fix.minutes).toFixed(3) } as CSSProperties} aria-hidden>
        {fix.agent ? <span className="fix-agent" /> : null}
      </span>
      <span className="fix-took">
        <span className="sr-only">
          fixed in {took(fix.minutes)}
          {fix.agent ? ", an agent got it" : null}
          {fix.checked ? ", Spooky checked it live" : null}
        </span>
        <span aria-hidden>{waitLabel(fix.minutes)}</span>
      </span>
    </li>
  );
}

/** The product example shown when no live feed is available: our Nov 9 break to fix, built from the trace's own times. */
const EXAMPLE_SECONDS = TRACE.live - TRACE.fail;
const EXAMPLE_TOOK = elapsed(EXAMPLE_SECONDS);
const INCIDENT_ISO = new Date(`${INCIDENT.date} UTC`).toISOString();
const INCIDENT_DATE = shortDate(INCIDENT_ISO);

export type LiveFixesState = { feed: Feed | null; all: PublicFix[]; strip?: PublicFix[]; complete: boolean; updating: boolean; loading: boolean; failed: boolean };

/**
 * Section two: the fixes that closed the loop (an agent got it, Spooky checked it live), newest five.
 * Every other fix sits behind "List every fix". With none closed yet it says so calmly, with no number.
 */
export function LiveFixesView({ feed, all, strip, complete, updating, loading, failed }: LiveFixesState) {
  const [listOpen, setListOpen] = useState(false);
  const closed = closedLoopCount(feed, all);
  const hasLoop = Boolean(feed && closed > 0);
  const top = strip ?? stripRows(all);
  const shown = new Set(top.map((f) => f.id));
  const rest = all.filter((f) => !shown.has(f.id));

  return (
    <section id="live-fixes" aria-labelledby="fixes-h" className="since wrap">
      <h2 id="fixes-h" className="since-h">
        {feed && hasLoop ? (
          <>
            {updating ? "Last known: " : null}<span className="font-mono tabular-nums">{closed}</span> loops closed since {shortDate(feed.since ?? feed.checkedAt)}.
          </>
        ) : (
          "Live fixes"
        )}
      </h2>
      {failed ? (
        <p className="since-sub" role="status">Could not load fixes. Retrying.</p>
      ) : feed && hasLoop ? (
        <p className="since-sub">Newest closed loops are below. <span className="font-mono tabular-nums">{feed.fixed}</span> fixes in all.{loading ? " Updating." : null}</p>
      ) : feed ? (
        <p className="since-sub" data-empty>Nothing to show yet. A fix shows here once an agent gets the alert and a live check confirms it.</p>
      ) : null}
      {!feed ? <p className="since-sub" data-example>{`Example: our own break on ${INCIDENT_DATE}, caught and fixed in ${EXAMPLE_TOOK}.`}</p> : null}
      {hasLoop ? (
        <p className="fix-legend">
          <span><span className="leg leg-caught" aria-hidden />caught</span>
          <span><span className="leg leg-agent" aria-hidden />agent got it</span>
          <span><span className="leg leg-checked" aria-hidden />checked live</span>
        </p>
      ) : null}
      <div aria-busy={loading} className="mt-12 min-[821px]:mt-14">
        {feed && (top.length > 0 || rest.length > 0) ? (
          <>
            {top.length ? (
              <ol className="fix-list" aria-label="Newest closed loops">
                {top.map((fix) => (
                  <FixRow key={fix.id} fix={fix} />
                ))}
              </ol>
            ) : null}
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
                  {rest.map((fix) => (
                    <FixRow key={fix.id} fix={fix} />
                  ))}
                </ol>
              </>
            ) : null}
            {!complete ? <p className="strip-status">Showing {all.length} of {feed.fixed}. Updating.</p> : null}
            <p className="sr-only" tabIndex={0} aria-label="Fix feed summary">
              {feedSummary(feed, all, updating)} The feed is anonymous: a time, the kind of break and how long the fix took.
            </p>
          </>
        ) : feed ? (
          <div className="fix-list-empty" />
        ) : (
          <ol className="fix-list" aria-label="Example fix">
            <li className="fix-row" data-example>
              <time className="fix-at" dateTime={INCIDENT_ISO.slice(0, 10)}>
                {INCIDENT_DATE} <span className="fix-clock">example</span>
              </time>
              <span className="fix-what">Deploy failed</span>
              <span className="fix-pair" data-checked="" style={{ "--len": ly(EXAMPLE_SECONDS / 60).toFixed(3) } as CSSProperties} aria-hidden>
                <span className="fix-agent" />
              </span>
              <span className="fix-took">{EXAMPLE_TOOK}</span>
            </li>
          </ol>
        )}
      </div>
    </section>
  );
}

/** Section two of the homepage, from the live feed. */
export function LiveFixes({ initial = null }: { initial?: Feed | null }) {
  return <LiveFixesView {...useFeed(initial)} />;
}
