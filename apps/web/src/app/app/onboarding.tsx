"use client";
/**
 * First run on Now (T5): ONE lead card for what the person came for, with one green button that does it. The goal they
 * arrived with, else Connect Vercel for a Vercel sign-in, else Add a URL. Every other way in (a host, a URL, the agent
 * line, GitHub, the Vercel install) sits once in "Other ways to set up", closed by default. A synced host or a first
 * job finishes setup. Gmail is not a setup step; an inbox is an optional extra in Settings. A connection that stops
 * later becomes a row in the open list. Reads the same /api/v1/connections data as Settings.
 */
import Link from "next/link";
import { Component, useId, useState, type ErrorInfo, type ReactNode } from "react";
import { Chevron, Meter, SectionTitle, buttonStyles, surface } from "@/components/ui";
import { SETUP_PROMPT } from "./agents/connect-agent";
import { ConnectionState } from "./connection-state";
import { CopyForAgent } from "./copy-for-agent";
import { authClient } from "@/lib/auth-client";
import { SETUP_HOSTS } from "@/lib/setup-status";
import { connectError, isSynced, progressLine, runningPercent, type Connection } from "./connection-model";

const GITHUB_START = "/api/connect/github/start?next=/app";
const GMAIL_START = "/api/connect/gmail/start?next=/app";
/** The Vercel connect form lives in Settings; ?vercel=open opens it. */
const VERCEL_START = "/app/settings?vercel=open#vercel";
/** Add a job, opened as Add a URL: a URL alone makes a load-only page check (#105). */
export const URL_START = "/app/jobs?add=page";
/** The Agents page opens its connect form (the setup prompt to paste) on ?connect=1. */
export const AGENT_START = "/app/agents?connect=1";

const live = (list: Connection[], provider: Connection["provider"]) => list.filter((c) => c.provider === provider && c.status !== "revoked");

/**
 * Setup is done with one watched job, or any active connection to a host that finished its first read.
 * With several Vercel connections, any one synced counts, not just the newest. GitHub never holds it up.
 */
export function onboardingComplete(list: Connection[], jobs = 0): boolean {
  if (jobs > 0) return true;
  return list.some((c) => (SETUP_HOSTS as readonly string[]).includes(c.provider) && isSynced(c));
}

/** The check a new sign-up came for, read from the link tag they first arrived with. */
export type CheckKind = "json" | "feed" | "page";

function kindFromWords(words: string): CheckKind | null {
  if (words.includes("json")) return "json";
  if (words.includes("feed") || words.includes("rss")) return "feed";
  if (words.includes("page") || words.includes("link") || words.includes("uptime")) return "page";
  return null;
}

/**
 * A check page's tag (seo-...) names a kind; any other tag names nothing. With no tag at all, the
 * landing path (an untagged Google visit to /monitor-json-endpoint) names it by the same words.
 */
export function arrivalCheckKind(ref: unknown, landingPath?: unknown): CheckKind | null {
  // The tag is stored text from a browser; anything that is not text names no goal (T5).
  if (ref && typeof ref === "string") return ref.startsWith("seo-") ? kindFromWords(ref) : null;
  if (ref || typeof landingPath !== "string" || !landingPath.startsWith("/")) return null;
  return kindFromWords(landingPath.toLowerCase());
}

const GOAL_WORDS: Record<CheckKind, string> = { json: "a JSON endpoint", feed: "a feed", page: "a page" };

/** The agent setup line, with the check they came for appended. */
export function goalPrompt(kind: CheckKind): string {
  return `${SETUP_PROMPT} Then watch ${GOAL_WORDS[kind]} at <URL I give you>.`;
}

/** One connected account under a step: identifier, numbers, state; a reconnect when it needs one. */
function Account({ c, primary, now }: { c: Connection; primary: boolean; now: number }) {
  const line = progressLine(c);
  const errored = c.status === "errored";
  const percent = runningPercent(c);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
      <span className="min-w-0 flex-1 basis-40 truncate font-mono text-[14px] text-fg">{c.display}</span>
      <ConnectionState c={c} now={now} />
      {line ? <span className={`num basis-full text-[14px] text-pretty ${errored ? "text-amber" : "text-fg-2"}`}>{line}</span> : null}
      {percent !== null ? (
        <div className="mt-1.5 basis-full">
          <Meter percent={percent} label={`${c.display} sync progress`} />
        </div>
      ) : null}
      {errored && c.provider === "gmail" ? (
        <a href={GMAIL_START} className={`${primary ? buttonStyles.repair : buttonStyles.secondary} mt-2`}>
          Reconnect
        </a>
      ) : null}
    </li>
  );
}

const GITHUB_NOTICE: Record<string, string> = {
  requested: "Install requested. An owner of that organization approves it on GitHub.",
  confirm: "Add the GitHub account that made the install to finish. Signing in to it only proves the install is yours; the install then links on its own.",
};

/** Row 1's line for a Vercel sign-in that has no live Vercel connection (B16). */
export const VERCEL_SIGN_IN_NOTE = "Signing in with Vercel doesn't link your projects. Connect it and Spooky finds your crons.";

export type Lead = "goal" | "vercel" | "url";

/** The one lead: the goal they came for, else Connect Vercel for a Vercel sign-in, else Add a URL. A goal that is not a known kind is no goal. */
export function leadFor(goal: unknown, vercelSignIn: boolean): Lead {
  if (typeof goal === "string" && Object.hasOwn(GOAL_WORDS, goal)) return "goal";
  return vercelSignIn ? "vercel" : "url";
}

const leadClass = `${surface} flex flex-col gap-4 px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6`;
const noteClass = "mt-1 max-w-[60ch] text-[14px] leading-[1.55] text-pretty text-fg-2";
const soft = "text-[14px] text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg hover:decoration-fg";

/** Add a URL as the lead: also the fallback when the lead above it cannot draw. */
function UrlLead() {
  return (
    <div className={leadClass}>
      <div className="min-w-0">
        <h3 className="text-[16px] leading-[1.3] font-medium text-balance text-fg">Watch any URL</h3>
        <p className={noteClass}>Any site, on any host. Spooky loads it on a schedule and tells you when it stops answering.</p>
      </div>
      <Link href={URL_START} className={`shrink-0 ${buttonStyles.primary}`}>
        Add a URL
      </Link>
    </div>
  );
}

function LeadCard({ lead, goal, vercelSignIn }: { lead: Lead; goal: CheckKind | null; vercelSignIn: boolean }) {
  if (lead === "goal" && goal) {
    // The check they came for, while the account has no jobs. The agent does it first (D2); the form is the fallback.
    return (
      <div className={leadClass}>
        <div className="min-w-0">
          <h3 className="text-[16px] leading-[1.3] font-medium text-balance text-fg">You came to watch {GOAL_WORDS[goal]}.</h3>
          <p className={noteClass}>Paste one line into your agent. It sets up the check and tells you what it watches.</p>
        </div>
        <CopyForAgent prompt={goalPrompt(goal)} label="Have your agent do it" button={`w-full justify-center font-medium sm:w-auto ${buttonStyles.primaryTone}`} className="w-full shrink-0 sm:w-auto" />
      </div>
    );
  }
  if (lead === "vercel" && vercelSignIn) {
    return (
      <div className={leadClass}>
        <div className="min-w-0">
          <h3 className="text-[16px] leading-[1.3] font-medium text-balance text-fg">Connect a host</h3>
          <p className={noteClass}>{VERCEL_SIGN_IN_NOTE}</p>
        </div>
        <Link href={VERCEL_START} className={`shrink-0 ${buttonStyles.primary}`}>
          Connect Vercel
        </Link>
      </div>
    );
  }
  return <UrlLead />;
}

/** A throw while drawing the lead draws Add a URL instead; the rest of Now never sees it. */
export class LeadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("setup lead failed", error, info.componentStack);
  }
  render() {
    return this.state.failed ? <UrlLead /> : this.props.children;
  }
}

/** One row of "Other ways to set up": a plain list item, title and one line, then its action. */
function Way({ title, note, children }: { title: ReactNode; note: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0">
        <h3 className="text-[16px] leading-[1.3] font-medium text-balance text-fg">{title}</h3>
        <p className={noteClass}>{note}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </li>
  );
}

/** The first screen after a Vercel install that watched crons: the count, the one next step as the one primary, then the same jobs. */
export function FirstRunResult({ count, jobs }: { count: number; jobs: string[] }) {
  return (
    <section aria-label="First run result" className="mb-12">
      <h2 className="text-[24px] leading-[1.2] font-medium text-fg">
        {count} {count === 1 ? "job" : "jobs"} now watched
      </h2>
      <Link href={AGENT_START} className={`mt-5 ${buttonStyles.primary}`}>
        Connect your agent
      </Link>
      <ul aria-label="Watched jobs" className="mt-8 border-t border-line-1">
        {jobs.map((name) => (
          <li key={name} className="border-b border-line-1 py-3 font-mono text-[14px] text-fg">
            {name}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Onboarding({
  connections,
  params,
  now,
  goal = null,
  vercelSignIn = false,
  installUrl = null,
  example = null,
}: {
  connections: Connection[];
  params: URLSearchParams;
  now: number;
  goal?: CheckKind | null;
  vercelSignIn?: boolean;
  /** The Vercel install link, when the integration is on and nothing from Vercel is connected. */
  installUrl?: string | null;
  /** The Example row under the lead card, drawn on the server: only on a new account's first screen. */
  example?: ReactNode;
}) {
  const [linking, setLinking] = useState(false);
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const gh = live(connections, "github");
  const vc = live(connections, "vercel");
  const ghActive = gh.some((c) => c.status === "active");
  const vcActive = vc.some((c) => c.status === "active");
  const lead = leadFor(goal, vercelSignIn);
  const accounts = [...vc, ...gh];

  const error = params.get("error");
  const githubNotice = params.get("github");

  const confirmGithub = async () => {
    setLinking(true);
    await authClient.linkSocial({ provider: "github", callbackURL: "/app", errorCallbackURL: "/login-message" });
    setLinking(false);
  };

  return (
    <section aria-labelledby="setup-title" className="mb-12">
      <SectionTitle id="setup-title">Setup</SectionTitle>

      {error ? <p className="mb-3 text-[14px] text-amber">{connectError(error)}</p> : null}
      {githubNotice && GITHUB_NOTICE[githubNotice] ? (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <p className="max-w-[60ch] text-[14px] text-fg-2">{GITHUB_NOTICE[githubNotice]}</p>
          {githubNotice === "confirm" ? (
            <button type="button" className={buttonStyles.secondary} disabled={linking} onClick={confirmGithub}>
              {linking ? "Redirecting…" : "Add GitHub account"}
            </button>
          ) : null}
        </div>
      ) : null}

      <LeadBoundary>
        <LeadCard lead={lead} goal={goal} vercelSignIn={vercelSignIn} />
      </LeadBoundary>

      {example}

      {accounts.length ? (
        <ul aria-label="Connected accounts" className="mt-4 divide-y divide-line-1 border-t border-line-1">
          {accounts.map((c) => (
            <Account key={c.id} c={c} primary={false} now={now} />
          ))}
        </ul>
      ) : null}

      <div className="mt-4">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={() => setOpen((v) => !v)}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg text-[14px] text-fg-2 outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-fg/40 sm:min-h-9"
        >
          <Chevron open={open} />
          Other ways to set up
        </button>
        <div id={regionId} role="region" aria-label="Other ways to set up" hidden={!open}>
          <ul className="mt-1 divide-y divide-line-1 border-t border-line-1">
            {installUrl ? (
              <Way title="Watch your Vercel crons" note="Install Spooky on Vercel and every cron is watched.">
                <a href={installUrl} className={buttonStyles.secondary}>
                  Install on Vercel
                </a>
              </Way>
            ) : null}
            {lead !== "vercel" ? (
              <Way title="Connect a host" note="Vercel, read-only. Projects, deploys and schedules join the map.">
                <Link href={VERCEL_START} className={vcActive ? buttonStyles.ghost : buttonStyles.secondary}>
                  {vcActive ? "Add another" : "Connect Vercel"}
                </Link>
              </Way>
            ) : null}
            {lead === "goal" && goal === "json" ? (
              <Way title="Add the JSON check here" note="Fill in the URL yourself instead of asking your agent.">
                <Link href={`/app/jobs?add=${goal}`} className={buttonStyles.secondary}>
                  Or add it here
                </Link>
              </Way>
            ) : null}
            {lead !== "url" ? (
              <Way title="Or watch any URL" note="Any site, on any host. Spooky loads it on a schedule and tells you when it stops answering.">
                <Link href={URL_START} className={buttonStyles.secondary}>
                  Add a URL
                </Link>
              </Way>
            ) : null}
            <Way title="Or have your agent set it up" note="Paste one line into your coding agent. It adds check-ins and checks on any host.">
              <CopyForAgent prompt={SETUP_PROMPT} label="Copy the setup line" button={buttonStyles.secondary}>
                <Link href={AGENT_START} className={soft}>
                  Connect with an agent
                </Link>
              </CopyForAgent>
            </Way>
            <Way
              title={
                <>
                  Install on GitHub so your agent can fix
                  <span className="ml-2 align-baseline font-mono text-[12px] font-normal text-fg-3">Optional</span>
                </>
              }
              note="Setup is done without it. The fix job needs it: you choose the repos on GitHub, and Spooky can start your fix workflow there."
            >
              <a href={GITHUB_START} className={ghActive ? buttonStyles.ghost : buttonStyles.secondary}>
                {ghActive ? "Add another" : "Install on GitHub"}
              </a>
            </Way>
          </ul>
        </div>
      </div>
    </section>
  );
}

