/**
 * Answer pages (the content/*.md files with their own route) may carry one figure under the intro. It is set in the
 * file's front matter, and a page without front matter renders exactly as before:
 *
 *   ---
 *   figure: missed-run
 *   ---
 *
 * The figure is drawn on the server: the trace figures from the homepage trace's own marks (_landing/trace-figure.tsx),
 * the skip-guard figure from a saved real run (_landing/skip-guard-figure.tsx). No client code.
 */
import type { ReactNode } from "react";
import { SkipGuardFigure } from "@/app/_landing/skip-guard-figure";
import { MissedRunTrace, PingOutcomesTrace } from "@/app/_landing/trace-figure";

const FIGURES: Record<string, () => ReactNode> = {
  "missed-run": () => <MissedRunTrace />,
  "ping-outcomes": () => <PingOutcomesTrace />,
  "skip-guard": () => <SkipGuardFigure />,
};
export const FIGURE_IDS = Object.keys(FIGURES);

/** Splits optional front matter from the Markdown. Throws on an unknown figure or field, so a typo fails the build. */
export function splitAnswer(raw: string): { markdown: string; figure: ReactNode } {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(raw.replace(/\r\n/g, "\n"));
  if (!m) return { markdown: raw, figure: null };
  let id: string | undefined;
  for (const line of m[1].split("\n")) {
    const kv = /^([a-z]+):\s*(.*)$/.exec(line.trim());
    if (!kv || kv[1] !== "figure") throw new Error(`answer front matter: unknown line "${line}"`);
    id = kv[2].trim();
  }
  if (!id || !FIGURES[id]) throw new Error(`answer front matter: figure must be one of ${FIGURE_IDS.join(", ")}`);
  return { markdown: m[2], figure: FIGURES[id]() };
}
