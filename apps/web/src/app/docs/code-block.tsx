import { Fragment } from "react";
import { CopyCode } from "./copy-code";

/** Leading width of a line in characters (a tab counts as two). */
function indentOf(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " ") n += 1;
    else if (c === "\t") n += 2;
    else break;
  }
  return n;
}

/**
 * A fenced code block: monospace, soft-wraps long lines with a hanging indent (continuation lines sit two
 * characters past the line's own indent), with a copy button. Each line is an inline-block span (full width) with
 * its newline outside it, so textContent, innerText, selection and the copy button all give the source, byte for byte.
 * `mark` is a substring: lines that contain it get a left rule and a faint wash. It changes style only, never the text.
 */
export function CodeBlock({ text, lang, mark }: { text: string; lang?: string; mark?: string }) {
  const lines = text.split("\n");
  return (
    <div className="group relative my-5 rounded-lg border border-line-2 bg-raised">
      <div className="flex items-center justify-between border-b border-line-1 pl-3 font-mono text-[12px] text-fg-3">
        <span>{lang || "text"}</span>
        <CopyCode value={text} />
      </div>
      <pre tabIndex={0} className="whitespace-pre-wrap p-3 font-mono text-[13px] leading-[1.6] text-fg [overflow-wrap:anywhere] [tab-size:2]">
        <code>
          {lines.map((line, i) => {
            const n = indentOf(line);
            return (
              <Fragment key={i}>
                <span
                  className="box-border inline-block w-full align-top"
                  {...(mark && line.includes(mark) ? { "data-mark": "" } : {})}
                  style={{
                    paddingLeft: `${n + 2}ch`,
                    textIndent: `-${n + 2}ch`,
                    ...(mark && line.includes(mark) ? { boxShadow: "inset 2px 0 0 var(--accent)", background: "color-mix(in oklch, var(--accent) 9%, transparent)" } : {}),
                  }}
                >
                  {line}
                </span>
                {i < lines.length - 1 ? "\n" : null}
              </Fragment>
            );
          })}
        </code>
      </pre>
    </div>
  );
}
