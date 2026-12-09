"use client";
/**
 * Factories: every agent factory's stations on one screen. The headline says whose move it is.
 * Each station is one row on a shared 7-day run trace (a tick per run, a tall red spike per
 * failure, a count where runs land within hours of each other) and the numbers its last run
 * sent: metric, token value, model. Every factory uses the same columns so they line up down the
 * page. A failed row says why (the run's note) and who is on it (a live claim). Real rows only,
 * from GET /api/v1/factory.
 */
import Link from "next/link";
import { useEffect, useState, type CSSProperties } from "react";
import { ErrorLine } from "@/components/ui";
import { breakPrompt } from "@/lib/break-guide";
import { CopyForAgent } from "../copy-for-agent";
import { useApi } from "@/components/use-api";
import {
  ago,
  clusters,
  dayMarks,
  dueIn,
  historyStart,
  leadLine,
  missingFields,
  modelName,
  money,
  orderFactories,
  percent,
  runTokens,
  shortName,
  splitStations,
  tracePoints,
  weekTotals,
  type Factory,
  type Station,
} from "./factories-model";

type Mark = { x: number; label: string };
type Col = { key: "metric" | "value" | "model"; label: string; width: string };
const ALL_COLS: Col[] = [
  { key: "metric", label: "last metric", width: "10rem" },
  { key: "value", label: "last run tokens", width: "7rem" },
  { key: "model", label: "model", width: "6rem" },
];
const jobHref = (id: string) => `/app/jobs#job-${id}`;

export function FactoriesView() {
  const panel = useApi<{ factories: Factory[] }>("/api/v1/factory", { pollMs: () => 60_000 });
  // The clock is read in an effect, once per refresh: a render-time Date.now() blocks prerendering.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), [panel.data]);
  if (panel.error) return <ErrorLine message={panel.error} />;
  if (!panel.data || now == null) return <div className="h-40" aria-busy="true" />;
  const factories = orderFactories(panel.data.factories);
  if (factories.length === 0) return <NoFactories />;
  const lead = leadLine(factories, now);
  const week = weekTotals(factories);
  const marks = dayMarks(now);
  // One set of columns for the whole page, so every factory's numbers sit under the same labels.
  const stations = factories.flatMap((f) => f.stations);
  const cols = ALL_COLS.filter((c) => stations.some((s) => present(s, c.key)));
  const grid = {
    "--row": ["13rem", "minmax(0,30rem)", "minmax(0,1fr)", ...cols.map((c) => c.width)].join(" "),
    "--nums": cols.map((_, i) => (i === 0 ? "minmax(0,1fr)" : "auto")).join(" ") || "none",
  } as CSSProperties;
  return (
    <div style={grid}>
      <header className="mb-14">
        <h1 className="max-w-[28ch] text-[34px] leading-[1.12] font-medium tracking-[-0.03em] text-balance text-fg sm:text-[38px]">
          {lead.broken ? (
            <Link href={jobHref(lead.broken.id)} className="text-red decoration-red/50 underline-offset-[6px] hover:underline focus-visible:underline">
              {lead.broken.name}
            </Link>
          ) : null}
          {lead.head}
        </h1>
        {lead.sub ? <p className="mt-3 text-[18px] text-fg-2">{lead.sub}</p> : null}
        {week.runs ? (
          <p className="num mt-5 font-mono text-[13px] text-fg-2">
            7 days: <span className="text-fg">{week.runs}</span> runs, <span className="text-fg">{percent(week.passRate)}</span> passed
            {week.totalTokens != null ? <>, <span className="text-fg">{week.totalTokens.toLocaleString("en-US")}</span> tokens</> : null}
            {week.tokenValueUsd != null ? (
              <>
                , <span className="text-fg">{money(week.tokenValueUsd)}</span> token value from {week.reportedRuns} runs that reported it
              </>
            ) : null}
          </p>
        ) : null}
      </header>
      {factories.map((f) => (
        <FactorySection key={f.name} factory={f} marks={marks} now={now} cols={cols} />
      ))}
      <p className="mt-12 max-w-[70ch] text-[13px] text-fg-3">
        Token value is what the tokens would cost at API rates, not a bill. A run that names its env shows prod or dev.
      </p>
    </div>
  );
}

function present(s: Station, key: Col["key"]): boolean {
  const lr = s.lastRun;
  if (!lr) return false;
  if (key === "metric") return lr.metricName != null && lr.metricValue != null;
  if (key === "value") return runTokens(lr) != null || lr.tokenValueUsd != null;
  return Boolean(lr.model);
}

const ROW = "sm:grid sm:[grid-template-columns:var(--row)] sm:items-center sm:gap-x-6";

function FactorySection({ factory: f, marks, now, cols }: { factory: Factory; marks: Mark[]; now: number; cols: Col[] }) {
  const { ran, waiting } = splitStations(f.stations);
  const missing = missingFields(f.stations);
  const runs = f.usage7d.runs;
  // Say where a short history starts once, not on every row that starts the same day.
  const notes = ran.map((s, i) => {
    const n = startNote(s, now);
    return n && (i === 0 || n !== startNote(ran[i - 1], now)) ? n : null;
  });
  // Columns keep their place on every factory; a label shows only where this factory sends it.
  const sends = new Set(cols.filter((c) => ran.some((s) => present(s, c.key))).map((c) => c.key));
  return (
    <section aria-labelledby={`f-${f.name}`} className="mt-14 first-of-type:mt-0">
      <div className="flex flex-wrap items-baseline gap-x-7 gap-y-1 border-b border-line-2 pb-3">
        <h2 id={`f-${f.name}`} className="flex-1 basis-full text-[19px] font-semibold tracking-[-0.015em] text-fg sm:basis-auto">
          {f.name}
        </h2>
        <span className="num font-mono text-[12px] text-fg-2">
          {runs ? (
            <>
              7 days: <span className="text-fg">{runs}</span> runs, <span className="text-fg">{percent(f.usage7d.passes / runs)}</span> passed
              {f.usage7d.totalTokens != null ? <>, <span className="text-fg">{f.usage7d.totalTokens.toLocaleString("en-US")}</span> tokens</> : null}
              {f.usage7d.tokenValueUsd != null ? (
                <>
                  , <span className="text-fg">{money(f.usage7d.tokenValueUsd)}</span> token value
                </>
              ) : null}
            </>
          ) : (
            "no runs in 7 days"
          )}
        </span>
      </div>
      {ran.length ? (
        <>
          <div className={`pt-3 pb-0.5 ${ROW}`} aria-hidden>
            <span className="hidden sm:block" />
            <DayAxis marks={marks} />
            <span className="hidden sm:block" />
            {cols.map((c) => (
              <span key={c.key} className="hidden text-right font-mono text-[11px] text-fg-3 sm:block">
                {sends.has(c.key) ? c.label : null}
              </span>
            ))}
          </div>
          <ul>
            {ran.map((s, i) => (
              <StationRow key={s.id} factory={f.name} station={s} now={now} marks={marks} cols={cols} startLabel={notes[i]} />
            ))}
          </ul>
        </>
      ) : null}
      {waiting.length ? (
        <p className="border-b border-line-1/60 py-3 font-mono text-[12px] leading-[1.7] text-fg-3">
          {waiting.length} waiting for a first run: {waiting.map((s, i) => (
            <span key={s.id}>
              <span className="whitespace-nowrap text-fg-2">{shortName(f.name, s.name)}</span>
              {i < waiting.length - 1 ? ", " : ""}
            </span>
          ))}
        </p>
      ) : null}
      {missing.length ? (
        <p className="pt-3 text-[13px] text-fg-3">
          These runs don&apos;t send {listWords(missing)} yet.{" "}
          <a href="/setup.md" className="text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg">
            Add them to the ping
          </a>
        </p>
      ) : null}
    </section>
  );
}

function listWords(w: string[]): string {
  return w.length < 3 ? w.join(" or ") : `${w.slice(0, -1).join(", ")} or ${w[w.length - 1]}`;
}

/** Where a short history starts, in words; null when the strip needs no note. */
function startNote(s: Station, now: number): string | null {
  const since = historyStart(s.recentRuns, now);
  if (!since || since.x <= 0.25) return null;
  return since.capped ? "older runs not shown" : `no runs before ${weekday(since.at)}`;
}

function StationRow({ factory, station: s, now, marks, cols, startLabel }: { factory: string; station: Station; now: number; marks: Mark[]; cols: Col[]; startLabel: string | null }) {
  const lr = s.lastRun!;
  const down = s.status === "down";
  const points = tracePoints(s.recentRuns, now);
  const ticks = clusters(points);
  const since = historyStart(s.recentRuns, now);
  const from = since ? since.x * 1000 : 0;
  const fails = points.filter((p) => p.fail).length;
  const env = lr.env === "prod" || lr.env === "dev" ? lr.env : null;
  return (
    <li className={`flex flex-col gap-2 border-b border-line-1/60 py-3.5 sm:gap-y-1.5 ${ROW}`}>
      <div className="flex items-baseline justify-between gap-4 sm:block">
        <Link
          href={jobHref(s.id)}
          className={`block text-[14px] leading-[1.3] font-medium [hyphens:manual] hover:underline hover:underline-offset-4 ${down ? "text-red" : "text-fg"}`}
        >
          {shortName(factory, s.name)}
        </Link>
        <p className="mt-0.5 flex shrink-0 gap-2 font-mono text-[12px] whitespace-nowrap text-fg-3">
          {down ? <span className="text-red">failed</span> : null}
          <span>{ago(lr.finishedAt, now)}</span>
          {env ? <span className="text-fg-2">{env}</span> : null}
        </p>
      </div>
      <div className="relative">
        <svg
          viewBox="0 0 1000 30"
          preserveAspectRatio="none"
          className="block h-[30px] w-full overflow-visible"
          role="img"
          aria-label={points.length ? `${points.length} runs in the last 7 days${fails ? `, ${fails} failed` : ""}` : "no runs in the last 7 days"}
        >
          {since ? <line x1="0" x2={from} y1="24" y2="24" className="stroke-line-1" strokeDasharray="2 4" vectorEffect="non-scaling-stroke" /> : null}
          <line x1={from} x2="1000" y1="24" y2="24" className="stroke-line-2" vectorEffect="non-scaling-stroke" />
          {marks.filter((m) => m.x * 1000 >= from).map((m) => (
            <line key={m.x} x1={m.x * 1000} x2={m.x * 1000} y1="20" y2="28" className="stroke-line-1" vectorEffect="non-scaling-stroke" />
          ))}
          {ticks.map((t) =>
            t.fail ? (
              <line key={t.x} x1={t.x * 1000} x2={t.x * 1000} y1="24" y2="0" className="stroke-red" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
            ) : (
              <line key={t.x} x1={t.x * 1000} x2={t.x * 1000} y1="24" y2="15" className="stroke-fg" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            ),
          )}
        </svg>
        {ticks
          .filter((t) => t.n > 1)
          .map((t) => (
            <span
              key={t.x}
              aria-hidden
              className={`num absolute top-0.5 font-mono text-[11px] leading-none text-fg-2 ${t.x > 0.97 ? "-translate-x-full" : "-translate-x-1/2"}`}
              style={{ left: `${t.x * 100}%` }}
            >
              ×{t.n}
            </span>
          ))}
        {points.length === 0 ? <span className="absolute top-[6px] left-0 font-mono text-[11px] leading-none text-fg-3">no runs in 7 days</span> : null}
        {startLabel ? <span className="absolute top-[6px] left-0 font-mono text-[11px] leading-none whitespace-nowrap text-fg-3">{startLabel}</span> : null}
      </div>
      <span className="hidden sm:block" />
      {cols.length ? (
        <div className="num grid [grid-template-columns:var(--nums)] gap-5 font-mono text-[13px] text-fg-2 sm:contents">
          {cols.map((c) => (
            <span key={c.key} className={c.key === "metric" ? "whitespace-nowrap sm:text-right" : "text-right"}>
              {c.key === "metric" && lr.metricName && lr.metricValue != null ? (
                <>
                  {lr.metricName.replace(/_/g, " ")}{"\u00a0"}<span className="text-fg">{lr.metricValue}</span>
                </>
              ) : c.key === "value" ? (
                runTokens(lr) != null || lr.tokenValueUsd != null ? (
                  <>
                    <span className="text-fg-3 sm:hidden">tokens </span>
                    {runTokens(lr)?.toLocaleString("en-US")}
                    {runTokens(lr) != null && lr.usageSource === "session_logs" ? <span className="text-fg-3"> from session logs</span> : null}
                    {runTokens(lr) != null && lr.tokenValueUsd != null ? <span className="text-fg-3"> · </span> : null}
                    {lr.tokenValueUsd != null ? money(lr.tokenValueUsd) : null}
                  </>
                ) : null
              ) : c.key === "model" ? (
                modelName(lr.model)
              ) : null}
            </span>
          ))}
        </div>
      ) : null}
      {down ? <WhyLine factory={factory} station={s} now={now} /> : null}
    </li>
  );
}

/** Under a failed row: what the run said, whose move it is, and the words to hand it to an agent. */
function WhyLine({ factory, station: s, now }: { factory: string; station: Station; now: number }) {
  const lr = s.lastRun!;
  const claim = s.claim;
  const next = dueIn(s.nextDueAt, now);
  return (
    <div className="flex flex-col gap-2 sm:[grid-column:2/-1]">
      <p className="max-w-[80ch] font-mono text-[12px] leading-[1.6] text-fg-3">
        {lr.status === "fail" ? "The job reported this run as failed" : `No run arrived on time. The last one, ${ago(lr.finishedAt, now)}, passed`}
        {lr.note ? (
          <>
            {" and said "}
            <span className="text-fg-2">&ldquo;{lr.note}&rdquo;</span>
          </>
        ) : null}
        .
      </p>
      <p className="flex items-start gap-2 text-[14px] leading-[1.45] text-fg">
        <span aria-hidden className={`mt-[7px] size-1.5 shrink-0 rounded-full ${claim ? "ring-1 ring-inset ring-fg-3" : "bg-red"}`} />
        <span>
          {claim ? `${claim.agent ?? "An agent"} claimed the fix ${ago(claim.at, now)}.` : `No agent has claimed the fix for ${ago(lr.finishedAt, now).replace(/ ago$/, "")}.`}
          {next ? <span className="text-fg-2">{next === "overdue" ? " The next run is overdue." : ` Next run ${next}.`}</span> : null}
        </span>
      </p>
      {claim ? null : (
        <CopyForAgent
          button="rounded-md border border-red/50 px-3 text-fg hover:border-red"
          label="Copy the fix for my agent"
          prompt={breakPrompt({
            project: s.project ?? factory,
            what: `the check-in "${s.name}" failed`,
            cause: lr.note ? `its last run said "${lr.note}"` : null,
            link: `https://spookyparticles.com${jobHref(s.id)}`,
            at: lr.finishedAt,
          })}
        />
      )}
    </div>
  );
}

function weekday(ms: number): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short" }).format(ms);
}

function DayAxis({ marks }: { marks: Mark[] }) {
  return (
    <span className="relative block h-4">
      {marks.map((m) => (
        <span
          key={m.x}
          className={`absolute top-0 pl-1 font-mono text-[11px] text-fg-3 ${m.x > 0.93 ? "hidden" : ""}`}
          style={{ left: `${m.x * 100}%` }}
        >
          {m.label}
        </span>
      ))}
      <span className="absolute top-0 right-0 font-mono text-[11px] text-fg-3">now</span>
    </span>
  );
}

function NoFactories() {
  return (
    <div className="max-w-[60ch]">
      <h1 className="text-[32px] leading-[1.12] font-medium tracking-[-0.03em] text-fg">No factory has sent a run yet.</h1>
      <p className="mt-3 text-[15px] text-fg-2">
        Add <span className="font-mono text-fg">factory</span> and <span className="font-mono text-fg">station</span> to a check-in ping and its runs show up
        here, with pass rate, tokens and model.{" "}
        <a href="/setup.md" className="underline decoration-line-3 underline-offset-4 hover:text-fg">
          How to add them
        </a>
      </p>
    </div>
  );
}
