/**
 * T5b: the one "Example" row on a new account's first screen. It shows our own real Nov 9 break and fix (the homepage's
 * record) so a new person sees what a catch looks like before they have one. The data is the INCIDENT constant only:
 * nothing here reads an API, writes a row, or counts as the person's incident, job or alert.
 *
 * T5c: it is drawn as the homepage trace's own line, with no box: a red dot at the break, a line to scale, a green dot at the
 * fix, mono times under them. The positions, times and "9m 48s" come from trace-math.ts, the same module the homepage trace uses.
 * Render this on the server and pass it down as a node: INCIDENT carries the whole build log, which must not ship in the /app client bundle. The homepage's trace (the animation) is not imported.
 */
import { INCIDENT } from "../_landing/incident";
import { at, clock, elapsed, TRACE } from "../_landing/trace-math";

/** Break to fix, in seconds: the failure's time to the fix going live. */
export const EXAMPLE_GAP = TRACE.live - TRACE.fail;

/** "9m 48s", the way the homepage trace writes it. */
export const exampleSpan = elapsed(EXAMPLE_GAP);

/** What a screen reader hears: plainly an example, not the person's data. */
export const EXAMPLE_LABEL = `Example of a past Spooky catch, not your data: ${INCIDENT.subject} on ${INCIDENT.date}, fixed ${INCIDENT.minutesToFix} later.`;

const from = `${at(TRACE.fail)}%`;
const to = `${at(TRACE.live)}%`;

export function ExampleRow() {
  return (
    <div role="group" aria-label={EXAMPLE_LABEL} className="mt-6">
      <p className="text-[13px] text-fg-3">Example</p>
      <div aria-hidden>
        <svg className="mt-3 block h-4 w-full overflow-visible" role="presentation">
          <line x1={from} x2={to} y1="8" y2="8" stroke="var(--red)" strokeWidth="2" />
          <circle cx={from} cy="8" r="5" fill="var(--red)" />
          <circle cx={to} cy="8" r="5" fill="var(--live)" />
        </svg>
        <div className="num relative mt-2 h-5 font-mono text-[12px] text-fg-2">
          <span className="absolute -translate-x-1 whitespace-nowrap" style={{ left: from }}>
            {clock(TRACE.fail)} UTC
          </span>
          <span className="absolute -translate-x-full whitespace-nowrap" style={{ left: to }}>
            {clock(TRACE.live)} UTC
          </span>
        </div>
        <p className="num mt-1 font-mono text-[14px] text-fg">{exampleSpan}</p>
      </div>
      <p className="mt-3 text-[14px] leading-[1.5] text-fg-2">Your first catch lands here.</p>
    </div>
  );
}
