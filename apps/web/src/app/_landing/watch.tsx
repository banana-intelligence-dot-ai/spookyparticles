"use client";

import { formatFixRow, JobTally, shortDate, useWatchFixes, waitLabel, type Feed } from "./live-fixes";

function ExpiryRuler() {
  return (
    <figure>
      <div className="relative mx-3 h-12 font-mono text-small text-amber">
        <svg className="absolute bottom-0 h-[18px] w-full" viewBox="0 0 300 18" preserveAspectRatio="none" aria-hidden>
          <defs>
            <pattern id="expiry-day" width="10" height="18" patternUnits="userSpaceOnUse">
              <path d="M.5 6v8" stroke="var(--fg-3)" />
            </pattern>
          </defs>
          <rect width="300" height="18" fill="url(#expiry-day)" />
          <path d="M0 14.5H300M299.5 0V15" stroke="var(--fg-3)" />
        </svg>
        {[30, 7, 1].map((days) => (
          <span key={days} className="absolute -translate-x-1/2 after:mx-auto after:mt-1 after:block after:h-[18px] after:w-0.5 after:bg-current" style={{ left: `${(1 - days / 30) * 100}%` }}>
            {days}
          </span>
        ))}
      </div>
      <figcaption>Days until expiry</figcaption>
    </figure>
  );
}

export function Watch({ recent }: { recent: Feed | null }) {
  const fixes = useWatchFixes(recent);
  // The feed omits commits, check-in sources, expiry warnings, and backup runs.
  const deploy = fixes.find((fix) => fix.what === "Deploy failed" && formatFixRow(fix) !== null);
  const deployRow = deploy ? formatFixRow(deploy) : null;
  const checked = fixes.find((fix) => fix.what === "Deploy failed" && fix.checked && formatFixRow(fix) !== null);
  const checkedRow = checked ? formatFixRow(checked) : null;
  return (
    <section className="since wrap watch-section" aria-labelledby="watch-h">
      <h2 id="watch-h" className="since-h" data-reveal>What Spooky watches</h2>
      <ol className="watch mt-6 border-t border-line-2 min-[821px]:mt-14">
        <li data-reveal>
          <h3 className="text-heading">Scheduled jobs</h3>
          <JobTally rows={fixes} />
        </li>
        <li data-reveal>
          <h3 className="text-heading">Check-ins</h3>
          <figure>
            <div className="flex h-12 items-center gap-3 font-mono text-small text-code">
              due
              <svg className="-mr-3 h-full w-[22%]" viewBox="0 0 80 48" preserveAspectRatio="none" fill="none" aria-hidden>
                <line x2="80" y1="24" y2="24" stroke="var(--fg-3)" />
                <path d="M28 24V6H52V24" stroke="var(--amber)" strokeWidth="1.5" strokeDasharray="4 3" />
              </svg>
              <span className="watch-grace"><span className="bg-bg-deep px-2">silence</span></span>
              <span className="text-red">alert</span>
            </div>
            <figcaption>Alert after the grace period</figcaption>
          </figure>
        </li>
        <li data-reveal>
          <h3 className="text-heading">Failed deploys</h3>
          {deploy && deployRow && <figure>
            <div className="watch-card px-3 py-2">
              <p className="mb-1 flex items-center gap-2 text-label text-fg-2">
                <span aria-hidden className="size-1.5 rounded-full bg-red" />
                Deploy failed
              </p>
              <code className="font-mono text-small text-cause">caught {deployRow.caught} UTC</code>
            </div>
            <figcaption>{shortDate(deploy.at)}, fixed in {waitLabel(deploy.minutes)}</figcaption>
          </figure>}
        </li>
        <li data-reveal>
          <h3 className="text-heading">Push checks</h3>
          {checked && checkedRow && <figure>
            <div className="watch-card px-3 py-2">
              <p className="mb-1 flex items-center gap-2 text-label text-fg-2">
                <span aria-hidden className="size-1.5 rounded-full bg-live" />
                Production
              </p>
              <code className="font-mono text-small text-live">Fix live · {checkedRow.fixed} UTC</code>
            </div>
            <figcaption>{shortDate(checked.at)} · checked live</figcaption>
          </figure>}
        </li>
        <li data-reveal>
          <h3 className="text-heading">Expiry warnings</h3>
          <ExpiryRuler />
        </li>
        <li data-reveal>
          <h3 className="text-heading">Backup runs</h3>
          <figure>
            <div className="flex items-center gap-3 font-mono text-small text-code">
              Spooky
              <svg className="min-w-8 flex-1" height="16" aria-hidden>
                <defs>
                  <marker id="workflow-tip" markerWidth="8" markerHeight="12" refX="8" refY="6">
                    <path d="M1 1l6 5-6 5" fill="none" stroke="var(--code)" />
                  </marker>
                </defs>
                <line x1="4" x2="100%" y1="8" y2="8" stroke="var(--fg-3)" markerEnd="url(#workflow-tip)" />
                <circle cx="4" cy="8" r="3.5" fill="var(--fg-2)" />
              </svg>
              GitHub workflow
            </div>
            <figcaption>Starts backup workflow, if set up</figcaption>
          </figure>
        </li>
      </ol>
    </section>
  );
}
