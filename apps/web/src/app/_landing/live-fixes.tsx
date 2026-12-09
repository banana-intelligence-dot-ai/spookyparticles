"use client";
/**
 * The live fix feed: the count in the top bar and the list of every fix below the trace. Reads
 * the public, anonymized feed (/api/v1/public/fixes) and refreshes every minute; the list pages
 * back through the same feed with a time and id cursor until it has every fix.
 */
import { useEffect, useState, type CSSProperties } from "react";

type PublicFix = { id: string; at: string; what: string; minutes: number; agent?: true; checked?: true };
type Feed = { fixed: number; loopClosed?: number; medianMinutes: number | null; since: string | null; fixes: PublicFix[]; more: boolean; checkedAt: string };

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
  complete: boolean;
  loading: boolean;
  failed: boolean;
  subs: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
};
let shared: Shared = { feed: null, all: [], complete: false, loading: false, failed: false, subs: new Set(), timer: null };
const emit = () => shared.subs.forEach((s) => s());

type Cursor = { at: string; id: string };

async function page(before?: Cursor): Promise<Feed | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const q = new URLSearchParams({ limit: String(PAGE) });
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

async function load() {
  if (shared.loading) return;
  shared.loading = true;
  shared.failed = false;
  emit();
  let feed: Feed | null = null;
  let rows: PublicFix[] = [];
  let before: Cursor | undefined;
  try {
    while (true) {
      const next = await page(before);
      if (!next) break;
      feed ??= next;
      rows = mergeFixes(rows, next.fixes);
      if (!next.more) {
        shared.feed = feed;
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

function useFeed(): { feed: Feed | null; all: PublicFix[]; complete: boolean; updating: boolean; loading: boolean; failed: boolean } {
  const [, bump] = useState(0);
  useEffect(() => {
    const sub = () => bump((n) => n + 1);
    shared.subs.add(sub);
    if (!shared.timer) {
      void load();
      shared.timer = setInterval(() => void load(), REFRESH_MS);
    }
    return () => {
      shared.subs.delete(sub);
      if (!shared.subs.size && shared.timer) {
        clearInterval(shared.timer);
        shared.timer = null;
      }
    };
  }, []);
  return { feed: shared.feed, all: shared.all, complete: shared.complete, updating: shared.loading || shared.failed, loading: shared.loading, failed: shared.failed };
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

const live = (f: Feed | null): f is Feed => Boolean(f && f.fixed > 0);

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

/** Top bar: one quiet live number, only once there is one. */
export function LiveCount() {
  const { feed, updating } = useFeed();
  if (!live(feed)) return null;
  return (
    <a href="#live-fixes" className="ml-auto inline-flex min-h-11 items-center gap-2 font-mono text-t1 text-fg-2 tabular-nums hover:text-fg">
      <PairGlyph />
      <span>
        {feed.fixed}
        <span className="max-[400px]:sr-only"> fixed</span>
      </span>
      {updating ? <span className="text-fg-3">updating</span> : null}
      <span className="sr-only"> after an alert, since {shortDate(feed.since ?? feed.checkedAt)}</span>
    </a>
  );
}

/** The longest wait drawn: one week. A longer fix fills the hairline. */
const FLOOR = 7 * 1440;
const LOG_MAX = Math.log10(FLOOR);
const ly = (minutes: number) => Math.log10(Math.max(1, Math.min(minutes, FLOOR))) / LOG_MAX;

const LATEST = 12;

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

/** Section two: every real fix since the feed began, live. */
export function LiveFixes() {
  const { feed, all, complete, updating, loading, failed } = useFeed();
  const [listOpen, setListOpen] = useState(false);
  const isLive = live(feed);

  return (
    <section id="live-fixes" aria-labelledby="fixes-h" className="since wrap">
      <h2 id="fixes-h" className="since-h">
        {isLive ? (
          <>
            {updating ? "Last known: " : null}<span className="font-mono tabular-nums">{feed.fixed}</span> fixed since {shortDate(feed.since ?? feed.checkedAt)}.
          </>
        ) : (
          "Live fixes"
        )}
      </h2>
      {failed ? <p className="since-sub" role="status">Could not load fixes. Retrying.</p> : isLive && feed.medianMinutes !== null ? <p className="since-sub">Half were fixed within {took(feed.medianMinutes)}.{feed.loopClosed ? <> <span className="font-mono tabular-nums">{feed.loopClosed}</span> had an agent on it and a live check.</> : null}{loading ? " Updating." : null}</p> : loading ? <p className="since-sub">Updating.</p> : feed && !isLive ? <p className="since-sub">No public fixes yet.</p> : <p className="since-sub" aria-hidden>&nbsp;</p>}
      {isLive && all.some((f) => f.agent || f.checked) ? (
        <p className="fix-legend">
          <span><span className="leg leg-agent" aria-hidden />agent got it</span>
          <span><span className="leg leg-checked" aria-hidden />checked live</span>
        </p>
      ) : null}
      <div aria-busy={loading} className="mt-12 min-[821px]:mt-14">
        {isLive ? (
          <>
            <ol className="fix-list" aria-label="Latest fixes, newest at the top">
              {all.slice(0, LATEST).map((fix) => (
                <FixRow key={fix.id} fix={fix} />
              ))}
            </ol>
            {all.length > LATEST ? (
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
                <ol id="fix-list" hidden={!listOpen} className="fix-list" aria-label="Earlier fixes" start={LATEST + 1}>
                  {all.slice(LATEST).map((fix) => (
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
        ) : (
          <div className="fix-list-empty" />
        )}
      </div>
    </section>
  );
}
