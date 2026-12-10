/** #66 follow-up Part 2: a future timed pause shows over a watch note on a Vercel job row. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
const { JobRow } = await import("./jobs-view");

const now = Date.parse("2026-12-04T12:00:00Z");
const job = {
  id: "j1", name: "Nightly digest", project: null, source: "vercel" as const, path: "/api/cron/digest", schedule: "0 3 * * *", timeZone: null, owner: null,
  alertMode: "normal" as const, maxRunMinutes: null, fallback: null, minCount: null, probe: null, watched: false, evidenceState: "not_readable" as const,
  watchNote: "Not readable yet. Open Settings to connect Vercel.", periodMinutes: 1440, graceMinutes: 60, status: "paused" as const, lastPingAt: null,
  lastPingKind: null, lastNote: null, nextDueAt: null, pausedUntil: null as string | null, missCount: 0, pingUrl: null,
};
const render = (pausedUntil: string | null) => renderToStaticMarkup(createElement(JobRow, { j: { ...job, pausedUntil }, now, onChanged: () => undefined, onNotice: () => undefined }));

describe("jobs row, timed pause over a watch note", () => {
  it("says Paused until while the pause is in the future, with no Settings link", () => {
    const html = render("2026-12-10T12:00:00Z");
    expect(html).toContain("Paused until");
    expect(html).not.toContain("/app/settings");
  });
  it("shows the watch note and Settings link when the pause is past", () => {
    const html = render("2026-12-01T12:00:00Z");
    expect(html).not.toContain("Paused until");
    expect(html).toContain("Not readable yet");
    expect(html).toContain("/app/settings");
  });
});
