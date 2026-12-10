/**
 * T5b: the one "Example" row on a new account's first screen. It shows our own real Nov 9 break and fix (the homepage's
 * record) so a new person sees what a catch looks like before they have one. The data is the INCIDENT constant only:
 * nothing here reads an API, writes a row, or counts as the person's incident, job or alert.
 *
 * T5c/T5e: it is drawn as the homepage trace in small, with no box: "9m 48s" big and centered, the two words over a
 * red dot and a green dot joined by a line, mono times under them. The line runs the full column, so the red dot's outer
 * left sits on the "Setup" heading's left and the green dot's outer right on the card's right (the svg is inset by the
 * dot radius, the dots overhang by it). The times and "9m 48s" come from trace-math.ts, the same module the homepage uses.
 * Render this on the server and pass it down as a node: INCIDENT carries the whole build log, which must not ship in the /app client bundle. The homepage's trace (the animation) is not imported.
 */
import { INCIDENT } from "../_landing/incident";
import { clock, elapsed, TRACE } from "../_landing/trace-math";

/** Break to fix, in seconds: the failure's time to the fix going live. */
export const EXAMPLE_GAP = TRACE.live - TRACE.fail;

/** "9m 48s", the way the homepage trace writes it. */
export const exampleSpan = elapsed(EXAMPLE_GAP);

/** What a screen reader hears: plainly an example, not the person's data. */
export const EXAMPLE_LABEL = `Example of a past Spooky catch, not your data: ${INCIDENT.subject} on ${INCIDENT.date}, fixed ${INCIDENT.minutesToFix} later.`;

/** "Nov 9": the incident's own date without the year, so the label never carries a typed date. */
export const exampleDate = INCIDENT.date.replace(/,\s*\d{4}$/, "");

/** TRACE holds times only, no event names, so the two words over the dots live here, one per moment (TRACE.fail, TRACE.live). */
const FAIL_WORDS = "Deploy failed";
const LIVE_WORDS = "Fix live";

export function ExampleRow() {
  return (
    <div role="group" aria-label={EXAMPLE_LABEL} className="mt-6">
      <p className="text-[13px] text-fg-3">{`Example: our production, ${exampleDate}`}</p>
      <div aria-hidden>
        <p className="num mt-3 text-center font-mono text-t5 leading-none text-fg">{exampleSpan}</p>
        <div className="relative mt-3 h-4 text-[12px] leading-4 text-fg-2">
          {/* Each word is one line, its outer edge on the dot's outer edge. */}
          <span className="absolute bottom-0 left-0 whitespace-nowrap text-left">{FAIL_WORDS}</span>
          <span className="absolute bottom-0 right-0 whitespace-nowrap text-right">{LIVE_WORDS}</span>
        </div>
        <svg className="mx-[5px] mt-1 block h-4 w-[calc(100%-10px)] overflow-visible" role="presentation">
          <line x1="0" x2="100%" y1="8" y2="8" stroke="var(--red)" strokeWidth="2" />
          <circle cx="0" cy="8" r="5" fill="var(--red)" />
          <circle cx="100%" cy="8" r="5" fill="var(--live)" />
        </svg>
        <div className="num mt-2 flex justify-between font-mono text-[12px] text-fg-2">
          <span className="whitespace-nowrap">{clock(TRACE.fail)} UTC</span>
          <span className="whitespace-nowrap">{clock(TRACE.live)} UTC</span>
        </div>
      </div>
      <p className="mt-3 text-[14px] leading-[1.5] text-fg-2">Your first catch lands here.</p>
    </div>
  );
}
