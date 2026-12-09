/**
 * Pure helpers for the Factories page: the lead sentence, the order of factories and stations,
 * where each run lands on the 7-day trace, and the plain words for missing numbers.
 * Real rows only: nothing here invents a value the ping did not send.
 */
export type TraceRun = { status: "ok" | "fail"; at: string; tokenValueUsd: number | null };
export type StationLastRun = {
  status: "ok" | "fail";
  finishedAt: string | null;
  model: string | null;
  env: "prod" | "dev" | "mixed";
  envLabel?: string;
  inputTokens?: number | null;
  outputTokens?: number | null;
  usageSource?: "ping" | "session_logs" | null;
  tokenValueUsd: number | null;
  metricName: string | null;
  metricValue: number | null;
  note?: string | null;
};
export type Claim = { agent: string | null; at: string; until: string };
export type Station = {
  id: string;
  name: string;
  status: string;
  lastRun: StationLastRun | null;
  last20Runs: number;
  passRate: number | null;
  recentRuns?: TraceRun[];
  claim?: Claim | null;
  project?: string | null;
  nextDueAt?: string | null;
};
export type Usage = { runs: number; passes: number; reportedRuns: number; totalTokens?: number | null; tokenValueUsd: number | null };
export type Factory = { name: string; last20Runs: number; passRate: number | null; usage7d: Usage; stations: Station[] };

export const WINDOW_MS = 7 * 86_400_000;

/** The station name without its factory prefix ("CMO / aeo" reads "aeo" under CMO). */
export function shortName(factory: string, name: string): string {
  for (const sep of [" station: ", " / ", ": "]) {
    if (name.startsWith(factory + sep)) return name.slice(factory.length + sep.length);
  }
  return name;
}

const broken = (s: Station) => s.status === "down";

/** Factories with a broken station first, then the rest in the API's order. */
export function orderFactories(factories: Factory[]): Factory[] {
  return factories
    .map((f, i) => ({ f, i, b: f.stations.some(broken) ? 0 : 1 }))
    .sort((a, b) => a.b - b.b || a.i - b.i)
    .map((x) => x.f);
}

/** Stations that ran (broken first), and stations still waiting for a first run. */
export function splitStations(stations: Station[]): { ran: Station[]; waiting: Station[] } {
  const ran = stations.filter((s) => s.lastRun).sort((a, b) => Number(!broken(a)) - Number(!broken(b)));
  return { ran, waiting: stations.filter((s) => !s.lastRun) };
}

export function ago(iso: string | null, nowMs: number): string {
  if (!iso) return "never";
  const m = Math.max(0, (nowMs - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${Math.round(m)}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}

export type Lead = { broken: { id: string; name: string } | null; head: string; sub: string | null };

/** When the next run is due, in plain words: "in 10h", "in 25m", or "overdue". */
export function dueIn(iso: string | null | undefined, nowMs: number): string | null {
  if (!iso) return null;
  const m = (Date.parse(iso) - nowMs) / 60_000;
  if (!Number.isFinite(m)) return null;
  if (m <= 0) return "overdue";
  if (m < 60) return `in ${Math.max(1, Math.round(m))}m`;
  if (m < 1440) return `in ${Math.round(m / 60)}h`;
  return `in ${Math.round(m / 1440)}d`;
}

/** The headline says whose move it is; the line under it says how the rest are doing. Only real failures lead. */
export function leadLine(factories: Factory[], nowMs: number): Lead {
  const all = factories.flatMap((f) => f.stations.map((s) => ({ f, s })));
  const ran = all.filter((x) => x.s.lastRun);
  const down = ran.filter((x) => broken(x.s));
  if (all.length === 0) return { broken: null, head: "No factory has sent a run yet.", sub: null };
  if (ran.length === 0)
    return { broken: null, head: all.length === 1 ? "1 station is waiting for a first run." : `${all.length} stations are waiting for a first run.`, sub: null };
  if (down.length === 0)
    return { broken: null, head: ran.length === 1 ? "The one station that ran is passing." : `All ${ran.length} stations that ran are passing.`, sub: null };
  const first = down[0];
  const others = ran.length - down.length;
  const more = down.length > 1 ? ` and ${down.length - 1} more` : "";
  const sub = others === 0 ? null : others === 1 ? "The other station that ran is passing." : `The other ${others} stations that ran are passing.`;
  return {
    broken: { id: first.s.id, name: shortName(first.f.name, first.s.name) },
    head: `${more} failed ${ago(first.s.lastRun!.finishedAt, nowMs)}.`,
    sub,
  };
}

/** The 7-day totals line, honest about how many runs reported a token value. */
export function weekTotals(factories: Factory[]) {
  const runs = factories.reduce((a, f) => a + f.usage7d.runs, 0);
  const passes = factories.reduce((a, f) => a + f.usage7d.passes, 0);
  const reported = factories.reduce((a, f) => a + f.usage7d.reportedRuns, 0);
  const totals = factories.map((f) => f.usage7d.totalTokens).filter((v): v is number => v != null);
  const values = factories.map((f) => f.usage7d.tokenValueUsd).filter((v): v is number => v != null);
  return {
    runs,
    passRate: runs ? passes / runs : null,
    reportedRuns: reported,
    totalTokens: totals.length ? totals.reduce((a, v) => a + v, 0) : null,
    tokenValueUsd: values.length ? values.reduce((a, v) => a + v, 0) : null,
  };
}

export function runTokens(run: Pick<StationLastRun, "inputTokens" | "outputTokens">): number | null {
  return run.inputTokens == null && run.outputTokens == null ? null : (run.inputTokens ?? 0) + (run.outputTokens ?? 0);
}

/** Each run's x position on the trace, 0 to 1 across the last 7 days. Older runs drop off. */
export function tracePoints(runs: TraceRun[] | undefined, nowMs: number): { x: number; fail: boolean }[] {
  const start = nowMs - WINDOW_MS;
  return (runs ?? [])
    .map((r) => ({ t: Date.parse(r.at), fail: r.status === "fail" }))
    .filter((r) => Number.isFinite(r.t) && r.t >= start && r.t <= nowMs)
    .map((r) => ({ x: (r.t - start) / WINDOW_MS, fail: r.fail }));
}

/** Where the station's history starts on the trace. The API keeps the 20 newest runs, so with
 * 20 the start is the cap, not a first run. Null when the history fills the whole window. */
export function historyStart(runs: TraceRun[] | undefined, nowMs: number): { x: number; capped: boolean; at: number } | null {
  const ts = (runs ?? []).map((r) => Date.parse(r.at)).filter(Number.isFinite);
  if (!ts.length) return null;
  const first = Math.min(...ts);
  const start = nowMs - WINDOW_MS;
  if (first <= start) return null;
  return { x: (first - start) / WINDOW_MS, capped: ts.length >= 20, at: first };
}

/** Runs that land within a few hours of each other, drawn as one tick with a count. */
export function clusters(points: { x: number; fail: boolean }[], gapHours = 4): { x: number; n: number; fail: boolean }[] {
  const gap = gapHours / (7 * 24);
  const out: { x: number; n: number; fail: boolean }[] = [];
  for (const p of [...points].sort((a, b) => a.x - b.x)) {
    const last = out[out.length - 1];
    if (last && p.x - last.x <= gap) {
      last.x = p.x;
      last.n += 1;
      last.fail ||= p.fail;
    } else out.push({ x: p.x, n: 1, fail: p.fail });
  }
  return out;
}

/** Midnight lines (Pacific by default) inside the window, with weekday labels. */
export function dayMarks(nowMs: number, timeZone = "America/Los_Angeles"): { x: number; label: string }[] {
  const start = nowMs - WINDOW_MS;
  const marks: { x: number; label: string }[] = [];
  const hour = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", hourCycle: "h23", minute: "numeric" });
  const day = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
  for (let t = Math.ceil(start / 3_600_000) * 3_600_000; t <= nowMs; t += 3_600_000) {
    const parts = hour.formatToParts(t);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    if (h === 0) marks.push({ x: (t - start) / WINDOW_MS, label: day.format(t) });
  }
  return marks;
}

export function money(v: number | null): string | null {
  return v == null ? null : `$${v.toFixed(2)}`;
}

export function percent(v: number | null): string | null {
  return v == null ? null : `${Math.round(v * 100)}%`;
}

export function modelName(m: string | null): string | null {
  if (!m) return null;
  return m.replace(/^claude-/, "").replace(/-(\d+)-(\d+)$/, " $1.$2");
}

/** Which numbers a factory's runs never send, so the page can say it once instead of per row. */
export function missingFields(stations: Station[]): string[] {
  const ran = stations.filter((s) => s.lastRun);
  if (!ran.length) return [];
  const miss: string[] = [];
  if (ran.every((s) => s.lastRun!.metricValue == null)) miss.push("a metric");
  if (ran.every((s) => runTokens(s.lastRun!) == null)) miss.push("tokens");
  if (ran.every((s) => !s.lastRun!.model)) miss.push("the model");
  return miss;
}
