import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { logTailAndCause } from "@/lib/providers/vercel";
import { renderDeployFailed } from "@/lib/alerts/deploy-failed";
import { BUILD_LOG, INCIDENT, REPLAY_BUILD_LOG } from "./incident";
import { at, clock, elapsed, shouldSweep, Trace, TRACE } from "./trace";

const s = (t: string) => t.split(":").map(Number).reduce((a, v) => a * 60 + v, 0);

describe("the Nov 9 incident record", () => {
  it("names the cause today's picker names for the real log", () => {
    expect(logTailAndCause(BUILD_LOG).cause).toBe(INCIDENT.cause);
    expect(BUILD_LOG.filter((l) => l.cause).map((l) => l.text)).toEqual([INCIDENT.cause]);
  });

  it("states the time to fix the timestamps give", () => {
    const gap = s(INCIDENT.fixed.readyAt) - s(INCIDENT.failed.failedAt);
    expect(INCIDENT.minutesToFix).toBe(`${Math.floor(gap / 60)} min ${gap % 60} s`);
    expect(s(INCIDENT.failed.failedAt) - s(INCIDENT.failed.startedAt)).toBe(INCIDENT.failed.seconds);
  });

  it("puts the fix commit between the failure and the fix going live", () => {
    expect(s(INCIDENT.fixed.committedAt)).toBeGreaterThan(s(INCIDENT.failed.failedAt));
    expect(s(INCIDENT.fixed.committedAt)).toBeLessThan(s(INCIDENT.fixed.readyAt));
  });

  it("uses the subject line the alert email really has", () => {
    const r = renderDeployFailed(
      { deploymentId: "d", project: INCIDENT.project, environment: "production", host: INCIDENT.host, at: null, cause: INCIDENT.cause, logTail: [], inspectorUrl: null, url: null },
      { todayUrl: "https://x/app", unsubscribeUrl: "https://x/u" },
    );
    expect(r.subject).toBe(INCIDENT.subject);
  });

  it("keeps only the real log lines leading to the cause", () => {
    const causeIndex = BUILD_LOG.findIndex((line) => line.cause);
    expect(REPLAY_BUILD_LOG).toEqual(BUILD_LOG.slice(causeIndex - 3, causeIndex + 1));
    expect(REPLAY_BUILD_LOG.at(-1)?.text).toBe(INCIDENT.cause);
  });
});

describe("the trace", () => {
  it("draws every event on its real UTC minute, in order", () => {
    expect(clock(TRACE.fail)).toBe(INCIDENT.failed.failedAt);
    expect(clock(TRACE.live)).toBe(INCIDENT.fixed.readyAt);
    expect(clock(TRACE.commit)).toBe(INCIDENT.fixed.committedAt);
    const order = [TRACE.t0, TRACE.start, TRACE.fail, TRACE.commit, TRACE.live, TRACE.t1].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(at(TRACE.t0)).toBe(0);
    expect(at(TRACE.t1)).toBe(100);
  });

  it("counts the span up to exactly the record's 9m 48s", () => {
    expect(elapsed(TRACE.live - TRACE.fail)).toBe("9m 48s");
    expect(elapsed(5)).toBe("0m 05s");
  });

  it("draws no time-axis tick labels and no third timestamp: only the failed and live times", () => {
    const text = renderToStaticMarkup(createElement(Trace)).replace(/<[^>]+>/g, " ");
    expect(text).not.toMatch(/before the push/i);
    expect(text.match(/\d{1,2}:\d{2}/g) ?? []).toHaveLength(4); // two layouts, each: failed, live
    expect(text.match(/UTC/g) ?? []).toHaveLength(4);
    expect(text).not.toMatch(/(?<![\d:])\d{1,2}:\d{2}(?!:?\d)/); // no hh:mm axis ticks (the two real times carry seconds)
  });

  it("does not sweep under reduced motion", () => {
    expect(shouldSweep(() => ({ matches: true }))).toBe(false);
    expect(shouldSweep((q) => ({ matches: q.includes("min-width: 768px") }))).toBe(true);
  });

  it("does not sweep on phones: the first screen shows the drawn trace at once", () => {
    expect(shouldSweep(() => ({ matches: false }))).toBe(false);
    expect(shouldSweep((q) => ({ matches: q.includes("reduce") }))).toBe(false);
  });

  it("server renders the finished frame with the real values", () => {
    const html = renderToStaticMarkup(createElement(Trace));
    const text = html.replace(/<[^>]+>/g, "");
    expect(text.match(/\d{2}:\d{2}(?::\d{2})?/g)).toEqual([
      INCIDENT.failed.failedAt, INCIDENT.fixed.readyAt, // wide
      INCIDENT.failed.failedAt, INCIDENT.fixed.readyAt, // tall
    ]);
    for (const hash of [INCIDENT.failed.commit, INCIDENT.fixed.commit]) {
      expect(text).not.toContain(hash);
      expect(html).toContain(hash);
    }
    for (const label of ["Production deploy failed", "Fix live", INCIDENT.cause, "9m48s", "Read from Vercel and git."]) {
      expect(text).toContain(label);
    }
    expect(html).not.toContain("trace-head");
    expect(html).toContain(`aria-label="Our production deploy of ${INCIDENT.failed.commit} failed`);
  });

  it("holds the finished frame back only with motion allowed on wide screens, and reveals it anyway", () => {
    const css = readFileSync(new URL("../globals.css", import.meta.url), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\) and \(min-width: 768px\) \{\s*\/\*[^*]*\*\/\s*\.js \.trace:not\(\[data-armed\]\)/);
    expect(css).toContain("animation: trace-late 0s 3s forwards");
  });

  it("follows the hero copy on the page", () => {
    const page = readFileSync(new URL("../page.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/\{COPY\.sub\}[\s\S]*\{COPY\.vercelNote\}[\s\S]*<Trace \/>[\s\S]*<WaysIn/);
  });
});
