/**
 * T3b: the test guard catching a skip. Every word is HTML text read from one saved fixture of a real run of our own
 * workflow (content/figures/skip-guard-run.json), so nothing is typed here that the run did not print. No client code, no
 * outside calls: the fixture is static. A test holds the rendered text equal to the fixture.
 *
 * The run's repo is private today, so the figure links nothing and gives only the date. If the fixture ever says
 * "public", the date links to the run.
 */
import { Fragment } from "react";
import run from "../../../content/figures/skip-guard-run.json";

export const SKIP_GUARD_LABEL = "Example from a real run";

const mono = "font-mono text-label";
/** One diff line: sign, then code that wraps inside the box. */
function DiffLine({ sign, text, tone }: { sign: "-" | "+"; text: string; tone: "red" | "green" }) {
  const bg = tone === "red" ? "bg-red/10" : "bg-accent/10";
  const fg = tone === "red" ? "text-red" : "text-accent";
  return (
    <p className={`${mono} flex gap-2 px-3 py-0.5 ${bg}`}>
      <span aria-hidden className={`select-none ${fg}`}>{sign}</span>
      <span className="min-w-0 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">{text}</span>
    </p>
  );
}

/** A path that may wrap after any "/", never inside the line number that follows it. */
function PathBreaks({ path }: { path: string }) {
  const parts = path.split("/");
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part}
          {i < parts.length - 1 ? <>/<wbr /></> : null}
        </Fragment>
      ))}
    </>
  );
}

export function SkipGuardFigure() {
  const { diff, annotation, summary, repoVisibility, runUrl, dateLabel } = run;
  const row = summary.row;
  const when = repoVisibility === "public" ? <a href={runUrl} className="underline decoration-line-3 underline-offset-4 hover:text-fg">{dateLabel}</a> : dateLabel;
  return (
    <figure className="my-7 max-w-full" aria-label={`${SKIP_GUARD_LABEL}: the test guard fails a pull request that adds a skipped test.`}>
      <p className="text-label text-fg-3">
        {SKIP_GUARD_LABEL}
        {" "}
        <span>{when}</span>
      </p>
      <div className="mt-2 overflow-hidden rounded-lg border border-line-2 bg-raised">
        <p className={`${mono} border-b border-line-1 px-3 py-1.5 text-fg-3 [overflow-wrap:anywhere]`}>{diff.file}</p>
        <DiffLine sign="-" text={diff.removed.text} tone="red" />
        <DiffLine sign="+" text={diff.added.text} tone="green" />
        <div className="mt-2 border-t border-line-1 px-3 py-2">
          <p className={`${mono} flex flex-wrap items-baseline gap-x-2 text-fg-3`}>
            <span className="text-red">{annotation.title}</span>
            <span className="[overflow-wrap:anywhere]">
              <PathBreaks path={annotation.path} />
              <span data-line="" className="whitespace-nowrap">{`:${annotation.line}`}</span>
            </span>
          </p>
          <p className="mt-1 text-small text-fg">{annotation.message}</p>
        </div>
        <div className="border-t border-line-1 px-3 py-2">
          <p className="text-label text-fg-3">{summary.heading}</p>
          <p className="mt-1 text-small text-fg-2">{summary.result}</p>
          <p className={`${mono} mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-fg`}>
            <span>{row.kind}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.file}</span>
            <span>{row.line}</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.detail}</span>
          </p>
        </div>
      </div>
    </figure>
  );
}
