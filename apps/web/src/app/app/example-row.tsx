/**
 * T5b: the one "Example" row on a new account's first screen. It shows our own real Nov 9 break and fix (the homepage's
 * record) so a new person sees what a catch looks like before they have one. The data is the INCIDENT constant only:
 * nothing here reads an API, writes a row, or counts as the person's incident, job or alert.
 *
 * PairGlyph comes from the homepage's live-fixes.tsx, read-only (took() is a client export, so the server cannot call it; a test holds the text equal to it).
 * Render this on the server and pass it down as a node: INCIDENT carries the whole build log, which must not ship in the /app client bundle. The homepage's trace (the animation) is not
 * imported: its "9m 48s" is composed here from the same INCIDENT times, in the same format.
 */
import { PairGlyph } from "../_landing/live-fixes";
import { INCIDENT } from "../_landing/incident";

const seconds = (hms: string) => hms.split(":").map(Number).reduce((a, v) => a * 60 + v, 0);

/** Break to fix, in seconds: the failure's time to the fix going live. */
export const EXAMPLE_GAP = seconds(INCIDENT.fixed.readyAt) - seconds(INCIDENT.failed.failedAt);

/** "9m 48s", the way the homepage trace writes it. */
export const exampleSpan = `${Math.floor(EXAMPLE_GAP / 60)}m ${String(EXAMPLE_GAP % 60).padStart(2, "0")}s`;

/** What a screen reader hears: plainly an example, not the person's data. */
export const EXAMPLE_LABEL = `Example of a past Spooky catch, not your data: ${INCIDENT.subject} on ${INCIDENT.date}, fixed ${INCIDENT.minutesToFix} later.`;

export function ExampleRow() {
  return (
    <div role="group" aria-label={EXAMPLE_LABEL} className="mt-4 rounded-2xl border border-line-1 px-4 py-4 sm:px-6">
      <p className="font-mono text-[12px] tracking-[0.04em] text-fg-3 uppercase">Example</p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2" aria-hidden>
        <PairGlyph />
        <span className="min-w-0 flex-1 basis-56 text-[14px] leading-[1.45] text-pretty text-fg">{INCIDENT.subject}</span>
        <span className="num font-mono text-[14px] text-fg-2">
          {INCIDENT.date}, fixed in {exampleSpan}
        </span>
      </div>
      <p className="mt-3 text-[14px] leading-[1.5] text-fg-2">Your first catch lands here.</p>
    </div>
  );
}
