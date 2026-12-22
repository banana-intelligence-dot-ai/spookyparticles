import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { IM_Fell_English } from "next/font/google";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { publicStatusPage, publicStatusPageExists, type PublicJob, type PublicJobStatus } from "@/lib/public-job-status";

const fell = IM_Fell_English({ weight: "400", style: ["normal", "italic"], subsets: ["latin"], display: "swap", variable: "--font-fell" });

export const metadata: Metadata = {
  title: "Status",
  robots: { index: false, follow: false },
};

// Unknown params must block until the cached public check can preserve a real 404 status.
export const instant = false;

const PAGE_CSS = `
.haunted-page{min-height:100vh;overflow-x:clip;background:#0E0E11;color:var(--fg);font-family:var(--font-geist-sans);padding:2rem 1rem 1.5rem}
.haunted-shell{width:min(70rem,100%);margin:0 auto}
.haunted-header{text-align:center}
.haunted-title{margin:0;color:#F2EFE6;font-family:var(--font-fell);font-size:64px;font-style:normal;font-weight:400;line-height:1.05;letter-spacing:-.01em}
.haunted-summary{margin:.75rem 0 0;color:#A8A8B0;font-family:var(--font-fell);font-size:20px;font-style:italic;font-weight:400;line-height:1.4}
.haunted-house{--haunted-roof-height:7.5rem;position:relative;box-sizing:border-box;width:min(61rem,calc(100% - 2rem));margin:3rem auto 0;padding:var(--haunted-roof-height) 48px 16px}
.haunted-facade{position:absolute;z-index:0;inset:0;overflow:visible}
.haunted-chimney,.haunted-roof,.haunted-walls{position:absolute;background:#1A1A1F}
.haunted-chimney{z-index:0;top:18px;left:74%;width:36px;height:var(--haunted-roof-height);box-sizing:border-box;border:1px solid rgba(255,255,255,.08)}
.haunted-roof{z-index:1;inset:0 0 auto;height:var(--haunted-roof-height);clip-path:polygon(0 100%,50% 0,100% 100%);background:linear-gradient(to bottom right,transparent calc(50% - .5px),rgba(255,255,255,.08) 50%,transparent calc(50% + .5px)) left/50% 100% no-repeat,linear-gradient(to bottom left,transparent calc(50% - .5px),rgba(255,255,255,.08) 50%,transparent calc(50% + .5px)) right/50% 100% no-repeat,#1A1A1F}
.haunted-walls{z-index:0;inset:var(--haunted-roof-height) 0 0}
.haunted-windows{position:relative;z-index:1;display:flex;flex-wrap:wrap;justify-content:center;row-gap:24px;width:100%;max-width:55rem;list-style:none;margin:0;padding:0}
.haunted-job{flex:0 0 33.333333%;min-width:0;padding:0 8px;text-align:center}
.haunted-window{position:relative;width:6rem;aspect-ratio:4/5;margin:0 auto 12px;box-sizing:border-box;overflow:visible;border:8px solid #2A2620;background:var(--raised-2)}
.haunted-window:before{content:"";position:absolute;z-index:3;inset:0;background:linear-gradient(90deg,transparent calc(50% - 1px),#2A2620 calc(50% - 1px) calc(50% + 1px),transparent calc(50% + 1px)),linear-gradient(transparent calc(50% - 1px),#2A2620 calc(50% - 1px) calc(50% + 1px),transparent calc(50% + 1px));pointer-events:none}
.haunted-window:after{content:"";position:absolute;z-index:4;right:-12px;bottom:-12px;left:-12px;height:4px;background:#2A2620;pointer-events:none}
.haunted-window--up{background:linear-gradient(180deg,#F2C46B 0%,#E8B04F 100%);box-shadow:0 0 28px rgba(242,196,107,.35)}
.haunted-window--late{background:#B8873A;box-shadow:0 0 16px rgba(184,135,58,.16);animation:window-flicker 3.2s steps(1,end) infinite}
.haunted-window--down{background:#0E0E11;box-shadow:0 16px 24px rgba(178,58,58,.12)}
.haunted-window--paused{background:var(--raised-2)}
.haunted-window--unknown{background:transparent}
.haunted-crack{position:absolute;z-index:2;inset:0;width:100%;height:100%;overflow:visible}
.haunted-curtains:before,.haunted-curtains:after{content:"";position:absolute;z-index:1;top:0;bottom:0;width:50%;background:linear-gradient(90deg,transparent 14%,rgba(0,0,0,.14) 24%,transparent 34%,transparent 58%,rgba(0,0,0,.12) 70%,transparent 82%),#393A40}
.haunted-curtains:before{left:0;box-shadow:inset -4px 0 8px rgba(0,0,0,.08)}
.haunted-curtains:after{right:0;transform:scaleX(-1);box-shadow:inset -4px 0 8px rgba(0,0,0,.08)}
.haunted-name{margin:0;overflow-wrap:anywhere;text-wrap:balance;color:var(--fg);font-size:16px;font-weight:560;line-height:1.35}
.haunted-state{margin:8px 0 0;color:#9A9AA3;font-size:14px;font-weight:500;line-height:1.4}
.haunted-state--up{color:#E8C06A}.haunted-state--late{color:var(--amber)}.haunted-state--down{color:var(--red)}.haunted-state--paused,.haunted-state--unknown{color:#9A9AA3}
.haunted-time{display:block;margin-top:4px;color:#A8A8B0;font:400 14px/1.4 var(--font-geist-sans);font-variant-numeric:tabular-nums}
.haunted-door{position:relative;z-index:1;width:48px;height:72px;margin:24px auto 4px;background:rgba(232,192,106,.35);box-shadow:inset 0 0 0 1px rgba(232,192,106,.18)}
.haunted-door:before{content:"";position:absolute;top:50%;right:8px;width:4px;height:4px;border-radius:50%;background:#E8C06A}
.haunted-door:after{content:"";position:absolute;right:-6px;bottom:-6px;left:-6px;height:6px;background:#2A2620}
.haunted-footer{margin-top:1rem;color:var(--fg-3);font-size:14px;line-height:1.5;text-align:center}
.haunted-footer a{color:var(--fg-2);text-decoration:underline;text-decoration-color:var(--line-3);text-underline-offset:.25rem}.haunted-footer a:hover{color:var(--fg)}
@keyframes window-flicker{0%,100%{opacity:1}7%{opacity:.82}9%{opacity:.96}31%{opacity:.88}33%{opacity:1}58%{opacity:.75}61%{opacity:.92}79%{opacity:.84}81%{opacity:.98}}
@media (max-width:767px){.haunted-title{font-size:40px}.haunted-summary{color:#C4C4CC;font-size:18px}.haunted-house{--haunted-roof-height:6rem;width:min(61rem,100%);margin-top:3rem;padding:var(--haunted-roof-height) 16px 16px}.haunted-chimney{top:12px;width:28px}.haunted-windows{row-gap:32px}.haunted-job{flex-basis:50%;min-width:min(8rem,50%);padding:0 4px}.haunted-window{width:5rem}.haunted-name{font-size:15px;text-wrap:balance;display:-webkit-box;min-height:2.7em;overflow:hidden;-webkit-box-orient:vertical;-webkit-line-clamp:2}.haunted-state{margin-top:6px}.haunted-door{width:44px;height:64px;margin-top:32px}}
@media (prefers-reduced-motion:reduce){.haunted-window--late{animation:none}}
`;

const PAGE_STATUS_WORDS: Record<PublicJobStatus, string> = {
  up: "Watching",
  late: "Worried",
  down: "Down",
  paused: "Asleep",
  unknown: "Waiting",
};

function relativeAge(iso: string, now: number) {
  const elapsedSeconds = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 1_000));
  const [amount, unit] = elapsedSeconds >= 86_400
    ? [Math.floor(elapsedSeconds / 86_400), "d"]
    : elapsedSeconds >= 3_600
      ? [Math.floor(elapsedSeconds / 3_600), "h"]
      : elapsedSeconds >= 60
        ? [Math.floor(elapsedSeconds / 60), "m"]
        : [elapsedSeconds, "s"];
  return `${amount}${unit} ago`;
}

function relativeCheckIn(iso: string, now: number) {
  return `checked in ${relativeAge(iso, now)}`;
}

function localCheckIn(iso: string) {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Window({ status }: { status: PublicJobStatus }) {
  return (
    <div className={`haunted-window haunted-window--${status}`} aria-hidden="true">
      {status === "down" ? (
        <svg className="haunted-crack" viewBox="0 0 80 100" preserveAspectRatio="none">
          <polyline points="39,5 48,23 40,39 53,57 43,75 50,95" fill="none" stroke="#E8E2D6" strokeOpacity="0.5" strokeWidth="1" strokeLinejoin="miter" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : null}
      {status === "paused" ? <span className="haunted-curtains" /> : null}
    </div>
  );
}

const STATUS_META: Record<PublicJobStatus, { order: number; awake: boolean }> = {
  down: { order: 0, awake: false },
  late: { order: 1, awake: true },
  up: { order: 2, awake: true },
  paused: { order: 3, awake: false },
  unknown: { order: 4, awake: false },
};

function statusHeadline(jobs: PublicJob[]) {
  if (jobs.some((job) => job.status === "down")) return "Spooky saw it die";
  if (jobs.some((job) => job.status === "late")) return "Spooky is worried";
  if (jobs.every((job) => job.status === "paused" || job.status === "unknown")) return "Spooky is asleep";
  return "Spooky is watching";
}

function statusSummary(jobs: PublicJob[], now: number) {
  const awake = jobs.filter((job) => STATUS_META[job.status].awake).length;
  const awakeSummary = awake === jobs.length ? `All ${jobs.length} awake.` : `${awake} of ${jobs.length} awake.`;
  const down = jobs
    .filter((job) => job.status === "down")
    .sort((a, b) => {
      const timeDifference = (b.lastCheckIn ? Date.parse(b.lastCheckIn) : -Infinity) - (a.lastCheckIn ? Date.parse(a.lastCheckIn) : -Infinity);
      return timeDifference || a.name.localeCompare(b.name);
    });
  if (!down.length) return awakeSummary;
  const mostRecent = down[0];
  const when = mostRecent.lastCheckIn ? relativeAge(mostRecent.lastCheckIn, now) : "just now";
  return `${awakeSummary} ${mostRecent.name} went dark ${when}.`;
}

function HauntedStatusFixture({ jobs, now = Date.now() }: { jobs: PublicJob[]; now?: number }) {
  const sortedJobs = [...jobs].sort((a, b) => STATUS_META[a.status].order - STATUS_META[b.status].order || a.name.localeCompare(b.name));
  const headline = statusHeadline(jobs);
  return (
    <main className="haunted-page">
      <style>{PAGE_CSS}</style>
      <div className="haunted-shell">
        <header className="haunted-header">
          <h1 className={`haunted-title ${fell.variable}`}>
            {headline === "Spooky saw it die" ? <>Spooky <em>saw it die</em></> : headline}
          </h1>
          <p className={`haunted-summary ${fell.variable}`}>{statusSummary(jobs, now)}</p>
        </header>
        <section className="haunted-house" aria-label="Public job status">
          <div className="haunted-facade" aria-hidden="true">
            <span className="haunted-chimney" />
            <span className="haunted-roof" />
            <span className="haunted-walls" />
          </div>
          <ul className="haunted-windows">
            {sortedJobs.map((job, index) => (
              <li key={`${job.name}-${index}`} className="haunted-job">
                <Window status={job.status} />
                <h2 className="haunted-name">{job.name}</h2>
                <p className={`haunted-state haunted-state--${job.status}`}>{PAGE_STATUS_WORDS[job.status]}</p>
                {job.lastCheckIn
                  ? <time className="haunted-time" dateTime={job.lastCheckIn} title={localCheckIn(job.lastCheckIn)}>{relativeCheckIn(job.lastCheckIn, now)}</time>
                  : <span className="haunted-time">no check-in yet</span>}
              </li>
            ))}
          </ul>
          <div className="haunted-door" aria-hidden="true" />
        </section>
        <footer className="haunted-footer">
          <a href="https://spookyparticles.com">This page is haunted by Spooky Particles</a>
        </footer>
      </div>
    </main>
  );
}

async function cachedPublicStatusPageExists(slug: string) {
  "use cache";
  cacheLife({ stale: 60, revalidate: 60, expire: 300 });
  return publicStatusPageExists(slug);
}

async function PublicStatus({ slug }: { slug: string }) {
  const jobs = await publicStatusPage(slug);
  if (!jobs) notFound();
  return <HauntedStatusFixture jobs={jobs} />;
}

export default async function PublicStatusPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!await cachedPublicStatusPageExists(slug)) notFound();
  return (
    <Suspense fallback={null}>
      <PublicStatus slug={slug} />
    </Suspense>
  );
}
