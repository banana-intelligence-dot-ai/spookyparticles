/**
 * The trace's drawing, once. Every mark on the homepage trace (the axis line, the ticks, the stems, the dots, the notes)
 * is defined here as a small server-renderable primitive with no client code. The homepage's interactive trace (trace.tsx)
 * draws with these and adds only the sweep and the pointer on top; the answer pages' static figure (MissedRunTrace, below)
 * draws with the same ones. A test holds that no other file writes these class names, so a copy cannot drift.
 *
 * Primitives take positions in percent along the axis (use `at` from trace-math.ts for a real time) and pass style and
 * extra classes straight through, so the homepage keeps its exact markup.
 */
import type { CSSProperties, ReactNode } from "react";

type Style = CSSProperties;
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

export function TraceLine({ kind, style }: { kind: "grey" | "build" | "red" | "green"; style?: Style }) {
  return <span className={`trace-line trace-${kind}`} style={style} />;
}

export function TraceWash({ style }: { style?: Style }) {
  return <span className="trace-wash" style={style} />;
}

/** A tick on the axis; `label` is the time under a major tick. */
export function TraceTick({ left, major, label }: { left: number; major?: boolean; label?: ReactNode }) {
  return (
    <span className={major ? "trace-tick trace-tick-major" : "trace-tick"} style={{ left: `${left}%` }}>
      {label ? <span>{label}</span> : null}
    </span>
  );
}

/** `on` set (true or false) makes the stem land with the sweep (trace-dyn, shown when on); the static figure leaves it out. */
export function TraceStem({ dir, tone, left, on, className }: { dir: "up" | "down"; tone: "red" | "green"; left: number; on?: boolean; className?: string }) {
  return <span className={cx("trace-stem", `trace-stem-${dir}`, on !== undefined && "trace-dyn", className, tone, on && "on")} style={{ left: `${left}%` }} />;
}

export function TraceDot({ tone, left, className }: { tone: "red" | "green" | "miss" | "alert"; left?: number; className?: string }) {
  return <span className={cx("trace-dot", tone, className)} style={left === undefined ? undefined : { left: `${left}%` }} />;
}

/** The small hollow mark: a commit on the homepage, a run that arrived in the figure. */
export function TraceMark({ left, className }: { left: number; className?: string }) {
  return <span className={cx("trace-mark", className)} style={{ left: `${left}%` }} />;
}

export function TraceNote({ as: Tag = "div", left, className, children }: { as?: "div" | "p"; left: number; className?: string; children: ReactNode }) {
  return <Tag className={cx("trace-note", className)} style={{ left: `${left}%` }}>{children}</Tag>;
}

/*
 * The answer pages' static figure: a scheduled job that misses a run. It is an example, not our incident, and says so.
 * The marks are empty spans; every word is HTML text, so search, screen readers and llms.txt read it.
 */

/** The axis runs 09:00 to 10:00 UTC, in minutes. */
const SPAN_MIN = 60;
const pct = (m: number) => (m / SPAN_MIN) * 100;
const hhmm = (m: number) => `09:${String(m).padStart(2, "0")}`;

export const MISSED_RUN = {
  every: 15,
  /** Runs that arrived, in minutes after 09:00. */
  beats: [0, 15, 30],
  missed: 45,
  grace: 10,
  alertAt: 55,
} as const;

export const MISSED_RUN_LABEL = `Example, not our incident: a job that runs every ${MISSED_RUN.every} minutes misses its ${hhmm(MISSED_RUN.missed)} run.`;
export const MISSED_RUN_CAPTION = `The ${hhmm(MISSED_RUN.missed)} run is missing. Spooky waits ${MISSED_RUN.grace} minutes of grace after it, then alerts you and your agent at ${hhmm(MISSED_RUN.alertAt)}.`;

export function MissedRunTrace() {
  const { beats, missed, grace, alertAt } = MISSED_RUN;
  return (
    <figure className="trace-figure" aria-label={MISSED_RUN_LABEL}>
      <p className="trace-figure-tag">Example: a missed run</p>
      <div className="trace-axis">
        <TraceLine kind="grey" />
        <TraceWash style={{ left: `${pct(missed)}%`, width: `${pct(grace)}%` }} />
        <TraceLine kind="red" style={{ left: `${pct(missed)}%`, width: `${pct(grace)}%` }} />
        {[...beats, missed].map((m) => (
          <TraceTick key={m} left={pct(m)} major label={hhmm(m)} />
        ))}
        {beats.map((m) => (
          <TraceMark key={m} left={pct(m)} />
        ))}
        <TraceStem dir="up" tone="red" left={pct(missed)} className="trace-fig-stem-missed" />
        <TraceStem dir="up" tone="green" left={pct(alertAt)} className="trace-fig-stem-alert" />
        <TraceDot tone="miss" left={pct(missed)} />
        <TraceDot tone="alert" left={pct(alertAt)} />
        <TraceNote left={pct(alertAt)} className="trace-note-end trace-fig-alert">
          <p className="trace-title">Alert to you and your agent</p>
          <p className="trace-meta">{hhmm(alertAt)} UTC</p>
        </TraceNote>
        <TraceNote left={pct(missed)} className="trace-note-end trace-fig-miss">
          <p className="trace-title">Missed run</p>
          <p className="trace-meta">{hhmm(missed)} UTC</p>
        </TraceNote>
        <TraceNote as="p" left={pct(missed + grace / 2)} className="trace-fig-grace trace-meta">
          grace {grace} min
        </TraceNote>
      </div>
      <figcaption className="trace-figure-caption">{MISSED_RUN_CAPTION}</figcaption>
    </figure>
  );
}
