"use client";
/**
 * The trace: the homepage's one picture. Our own production deploy failed on Nov 9, 2026 and the
 * fix went live 9 min 48 s later. That span is drawn to scale on a real UTC axis, full bleed: the
 * line comes in grey from the left edge, turns red at the failure, and leaves green off the right
 * edge once the fix is live. Every value comes from incident.ts (Vercel's API and the git log).
 *
 * It answers the visitor: a write head sweeps the axis once when the trace comes into view (the red
 * span draws and the number counts up), and on wide screens the pointer moves the head and reads the
 * time and state at that minute. Reduced motion, or no JavaScript: the finished frame, at once.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { INCIDENT } from "./incident";

const sec = (hms: string) => hms.split(":").map(Number).reduce((a, v) => a * 60 + v, 0);

/** Seconds since midnight UTC. The axis runs 22:29 to 22:42, whole minutes around the incident. */
export const TRACE = {
  t0: sec("22:29:00"),
  t1: sec("22:42:00"),
  start: sec(INCIDENT.failed.startedAt),
  fail: sec(INCIDENT.failed.failedAt),
  commit: sec(INCIDENT.fixed.committedAt),
  live: sec(INCIDENT.fixed.readyAt),
} as const;

const SPAN = TRACE.t1 - TRACE.t0;
/** Where a time sits on the axis, in percent. */
export const at = (t: number) => ((t - TRACE.t0) / SPAN) * 100;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function clock(t: number) {
  const s = Math.round(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

/** "9m 48s": the gap in the build's own units, tabular so the count never jitters. */
export function elapsed(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export type Readout = { time: string; state: string; tone: "fg" | "green" };

/** What the record says at time t. Only the four real events change it. */
export function readout(t: number): Readout {
  const time = `${clock(t)} UTC`;
  if (t < TRACE.start) return { time, state: "before the push", tone: "fg" };
  if (t < TRACE.fail) return { time, state: `building ${INCIDENT.failed.commit}`, tone: "fg" };
  if (t < TRACE.commit) return { time, state: "", tone: "fg" };
  if (t < TRACE.live) return { time, state: `fix ${INCIDENT.fixed.commit} building`, tone: "fg" };
  return { time, state: "fix live", tone: "green" };
}

type MatchMedia = (query: string) => Pick<MediaQueryList, "matches">;
/** Sweep only where the CSS holds the frame back (min-width 768 px, motion allowed): phones and reduced motion get the finished frame at once. */
export function shouldSweep(matchMedia: MatchMedia) {
  return !matchMedia("(prefers-reduced-motion: reduce)").matches && matchMedia("(min-width: 768px)").matches;
}

/** The count, with its units set smaller and quieter so the digits carry it. */
function Count({ seconds }: { seconds: number }) {
  const [m, rest] = elapsed(seconds).split("m ");
  return (
    <p className="trace-count">
      {m}
      <span className="trace-unit">m</span>
      <span className="trace-sec">{rest.slice(0, -1)}</span>
      <span className="trace-unit">s</span>
    </p>
  );
}

const SWEEP_MS = 2600;
/** Ease in and out, so the head leaves gently and settles on the green. */
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

const TICKS = Array.from({ length: 14 }, (_, m) => TRACE.t0 + m * 60);

export function Trace() {
  /** Head position as a time. The finished frame (no JS, reduced motion) is the head at the end. */
  const [head, setHead] = useState<number>(TRACE.t1);
  const [pointer, setPointer] = useState<number | null>(null);
  const [armed, setArmed] = useState(false);
  const axis = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const frame = useRef(0);

  const sweep = useCallback(() => {
    cancelAnimationFrame(frame.current);
    if (!shouldSweep(window.matchMedia)) {
      setHead(TRACE.t1);
      return;
    }
    const began = performance.now();
    const tick = (now: number) => {
      const x = clamp01((now - began) / SWEEP_MS);
      setHead(TRACE.t0 + ease(x) * SPAN);
      if (x < 1) frame.current = requestAnimationFrame(tick);
    };
    setHead(TRACE.t0);
    frame.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    setArmed(true);
    if (!shouldSweep(window.matchMedia)) return;
    setHead(TRACE.t0);
    const el = root.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      sweep();
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          sweep();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, [sweep]);

  const move = (e: PointerEvent<HTMLElement>) => {
    if (e.pointerType === "touch") return;
    const box = axis.current?.getBoundingClientRect();
    if (!box || !box.width) return;
    setPointer(TRACE.t0 + clamp01((e.clientX - box.left) / box.width) * SPAN);
  };

  const shown = pointer ?? (head < TRACE.t1 ? head : null);
  const reading = shown === null ? null : readout(shown);
  const on = (t: number) => head >= t;
  const redFill = clamp01((head - TRACE.fail) / (TRACE.live - TRACE.fail));
  /** The count follows the head: the sweep runs it up, the pointer scrubs it. */
  const count = Math.min(Math.max((pointer ?? head) - TRACE.fail, 0), TRACE.live - TRACE.fail);
  const gapLabel = pointer !== null && pointer > TRACE.fail && pointer < TRACE.live ? "since the failure" : "failed build to fix live";
  const mid = (at(TRACE.fail) + at(TRACE.live)) / 2;
  const x = (t: number): CSSProperties => ({ left: `${at(t)}%` });
  const vars = {
    "--p-red": redFill,
    "--p-green": clamp01((head - TRACE.live) / (TRACE.t1 - TRACE.live)),
  } as CSSProperties;

  return (
    <figure
      ref={root}
      className="trace"
      data-armed={armed ? "" : undefined}
      style={vars}
      aria-label={`Our production deploy of ${INCIDENT.failed.commit} failed on ${INCIDENT.date} at ${INCIDENT.failed.failedAt} UTC: ${INCIDENT.cause} Spooky caught it on its own. The fix, ${INCIDENT.fixed.commit}, was live at ${INCIDENT.fixed.readyAt} UTC, ${INCIDENT.minutesToFix} later.`}
      onPointerMove={move}
      onPointerLeave={() => setPointer(null)}
    >
      {/* Wide screens: one horizontal UTC axis, to scale. */}
      <div className="trace-wide" aria-hidden>
        <div ref={axis} className="trace-axis">
          <span className="trace-line trace-grey" style={{ right: `${100 - at(TRACE.start)}%` }} />
          <span className="trace-line trace-build" style={{ ...x(TRACE.start), width: `${at(TRACE.fail) - at(TRACE.start)}%`, opacity: on(TRACE.start) ? 1 : 0 }} />
          <span className="trace-wash" style={{ ...x(TRACE.fail), width: `${at(TRACE.live) - at(TRACE.fail)}%` }} />
          <span className="trace-line trace-red" style={{ ...x(TRACE.fail), width: `${at(TRACE.live) - at(TRACE.fail)}%` }} />
          <span className="trace-line trace-green" style={x(TRACE.live)} />

          {TICKS.map((t, i) => (
            <span key={t} className={i % 2 ? "trace-tick trace-tick-major" : "trace-tick"} style={x(t)}>
              {i % 2 && Math.abs(t - TRACE.commit) > 30 ? <span>{clock(t).slice(0, 5)}</span> : null}
            </span>
          ))}

          <span className={`trace-stem trace-stem-up trace-dyn red${on(TRACE.fail) ? " on" : ""}`} style={x(TRACE.fail)} />
          <span className={`trace-stem trace-stem-down trace-dyn red${on(TRACE.fail) ? " on" : ""}`} style={x(TRACE.fail)} />
          <span className={`trace-stem trace-stem-up trace-dyn green${on(TRACE.live) ? " on" : ""}`} style={x(TRACE.live)} />
          <span className={`trace-stem trace-stem-down trace-dyn green${on(TRACE.commit) ? " on" : ""}`} style={x(TRACE.commit)} />

          <span className={`trace-dot red trace-dyn${on(TRACE.fail) ? " on" : ""}`} style={x(TRACE.fail)} />
          <span className={`trace-mark trace-dyn${on(TRACE.commit) ? " on" : ""}`} style={x(TRACE.commit)} />
          <span className={`trace-dot green trace-dyn${on(TRACE.live) ? " on" : ""}`} style={x(TRACE.live)} />

          <div className={`trace-note trace-note-top trace-dyn${on(TRACE.fail) ? " on" : ""}`} style={x(TRACE.fail)}>
            <p className="trace-title">Production deploy failed</p>
            <p className="trace-meta">{INCIDENT.failed.failedAt} UTC <span>{INCIDENT.failed.commit}</span></p>
          </div>
          <p className={`trace-note trace-note-low trace-cause trace-dyn${on(TRACE.fail) ? " on" : ""}`} style={x(TRACE.fail)}>
            {INCIDENT.cause}
          </p>
          <div className={`trace-note trace-note-top trace-note-end trace-dyn${on(TRACE.live) ? " on" : ""}`} style={x(TRACE.live)}>
            <p className="trace-title">Fix live</p>
            <p className="trace-meta trace-meta-green">{INCIDENT.fixed.readyAt} UTC <span>{INCIDENT.fixed.commit}</span></p>
          </div>
          <p className={`trace-note trace-note-low trace-note-end trace-meta trace-dyn${on(TRACE.commit) ? " on" : ""}`} style={x(TRACE.commit)}>
            fix committed {INCIDENT.fixed.committedAt}
          </p>

          <div className={`trace-gap trace-dyn${on(TRACE.fail) ? " on" : ""}`} style={{ left: `${mid}%` }}>
            <p className="trace-meta">{gapLabel}</p>
            <Count seconds={count} />
          </div>

          {shown !== null && reading ? (
            <>
              <span className="trace-head" style={x(shown)} />
              <p className={`trace-readout tone-${reading.tone}`} style={x(shown)}>
                {reading.time}
                {reading.state ? <span>{reading.state}</span> : null}
              </p>
            </>
          ) : null}
        </div>
      </div>

      {/* Phones: the same span, top to bottom. */}
      <div className="trace-tall" aria-hidden>
        <span className="trace-v trace-v-grey" />
        <div className="trace-v-broken">
          <span className="trace-v trace-v-red" />
          <span className={`trace-dot red trace-dyn${on(TRACE.fail) ? " on" : ""}`} />
          <div className={`trace-dyn${on(TRACE.fail) ? " on" : ""}`}>
            <p className="trace-title">Production deploy failed</p>
            <p className="trace-meta">{INCIDENT.failed.failedAt} UTC <span>{INCIDENT.failed.commit}</span></p>
            <p className="trace-cause">{INCIDENT.cause}</p>
            <p className="trace-meta trace-gap-label">failed build to fix live</p>
            <Count seconds={count} />
          </div>
        </div>
        <div className="trace-v-fixed">
          <span className="trace-v trace-v-green" />
          <span className={`trace-dot green trace-dyn${on(TRACE.live) ? " on" : ""}`} />
          <div className={`trace-dyn${on(TRACE.live) ? " on" : ""}`}>
            <p className="trace-title">Fix live</p>
            <p className="trace-meta trace-meta-green">{INCIDENT.fixed.readyAt} UTC <span>{INCIDENT.fixed.commit}</span></p>
          </div>
        </div>
      </div>

      <figcaption className="trace-caption">Our production, {INCIDENT.date}. Spooky caught the failed build on its own and emailed the log. Read from Vercel and git.</figcaption>
    </figure>
  );
}
