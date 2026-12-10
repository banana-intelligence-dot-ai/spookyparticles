/**
 * The trace's time math, with no client code, so a server component (the app's Example row) can draw the same
 * axis the homepage does. trace.tsx re-exports all of it. Every value comes from incident.ts.
 */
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

export const SPAN = TRACE.t1 - TRACE.t0;
/** Where a time sits on the axis, in percent. */
export const at = (t: number) => ((t - TRACE.t0) / SPAN) * 100;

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
