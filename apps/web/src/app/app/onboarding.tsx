"use client";
/**
 * First run on Now: connect a host, watch any URL, or paste the agent setup line; a synced host or a first job finishes
 * setup. Installing on GitHub is the optional third step, for the fix job. The coding agent is not a step here: the agent banner
 * over every app page asks for it until one is connected. Gmail is not a setup step; an inbox is an
 * optional extra in Settings. A connection that stops later becomes a row in the open list. Reads the
 * same /api/v1/connections data as Settings.
 */
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Meter, SectionTitle, buttonStyles, surface } from "@/components/ui";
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
export function arrivalCheckKind(ref: string | null | undefined, landingPath?: string | null): CheckKind | null {
  if (ref) return ref.startsWith("seo-") ? kindFromWords(ref) : null;
  if (!landingPath || !landingPath.startsWith("/")) return null;
  return kindFromWords(landingPath.toLowerCase());
}

const GOAL_WORDS: Record<CheckKind, string> = { json: "a JSON endpoint", feed: "a feed", page: "a page" };

/** The agent setup line, with the check they came for appended. */
export function goalPrompt(kind: CheckKind): string {
  return `${SETUP_PROMPT} Then watch ${GOAL_WORDS[kind]} at <URL I give you>.`;
}

type StepState = "todo" | "syncing" | "done" | "errored";

function stepState(list: Connection[], provider: Connection["provider"]): StepState {
  const mine = live(list, provider);
  if (!mine.length) return "todo";
  if (mine.some((c) => c.status === "errored")) return "errored";
  if (mine.some(isSynced)) return "done";
  return "syncing";
}

/** Drawn state mark, 20px. Not a number: order is already the reading order. */
function Mark({ state }: { state: StepState }) {
  const label = {
    todo: "Not started",
    syncing: "Syncing",
    done: "Done",
    errored: "Needs attention",
  }[state];
  return (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" role="img" aria-label={label}>
      {state === "done" ? (
        <>
          <circle cx="10" cy="10" r="9" className="fill-fg" />
          <path d="M6 10.4 8.7 13 14 7.4" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="stroke-bg" />
        </>
      ) : state === "errored" ? (
        <>
          <circle cx="10" cy="10" r="8.5" fill="none" strokeWidth="1.25" className="stroke-amber" />
          <path d="M10 5.8v5" strokeWidth="1.6" strokeLinecap="round" className="stroke-amber" />
          <circle cx="10" cy="13.9" r="0.95" className="fill-amber" />
        </>
      ) : state === "syncing" ? (
        <>
          <circle cx="10" cy="10" r="8.5" fill="none" strokeWidth="1.25" className="stroke-line-3" />
          <g className="orbit">
            <path d="M10 1.5a8.5 8.5 0 0 1 8.5 8.5" fill="none" strokeWidth="1.5" strokeLinecap="round" className="stroke-fg" />
          </g>
        </>
      ) : (
        <circle cx="10" cy="10" r="8.5" fill="none" strokeWidth="1.25" className="stroke-fg-3" />
      )}
    </svg>
  );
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

function Step({
  state,
  title,
  note,
  action,
  accounts,
  now,
}: {
  state: StepState;
  title: ReactNode;
  note: ReactNode;
  action?: ReactNode;
  accounts?: Connection[];
  now: number;
}) {
  const anyActive = accounts?.some((c) => c.status === "active") ?? false;
  return (
    <li className="grid grid-cols-[20px_1fr] gap-x-4 border-b border-line-1 px-4 py-5 last:border-b-0 sm:px-6">
      <div className="pt-3 sm:pt-px">
        <Mark state={state} />
      </div>
      <div className="min-w-0">
        <div className="flex min-h-5 items-center justify-between gap-4">
          <h3 className="min-w-0 text-[16px] leading-[1.3] font-medium text-balance text-fg">{title}</h3>
          {action ? <div className="shrink-0 sm:-my-1.5">{action}</div> : null}
        </div>
        <p className="mt-1 max-w-[60ch] text-[14px] leading-[1.55] text-pretty text-fg-2">{note}</p>
        {accounts?.length ? (
          <ul className="mt-3 divide-y divide-line-1 border-t border-line-1">
            {accounts.map((c) => (
              <Account key={c.id} c={c} primary={!anyActive} now={now} />
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

const GITHUB_NOTICE: Record<string, string> = {
  requested: "Install requested. An owner of that organization approves it on GitHub.",
  confirm: "Add the GitHub account that made the install to finish. Signing in to it only proves the install is yours; the install then links on its own.",
};

/** Row 1's line for a Vercel sign-in that has no live Vercel connection (B16). */
export const VERCEL_SIGN_IN_NOTE = "Signing in with Vercel doesn't link your projects. Connect it and Spooky finds your crons.";

export function Onboarding({ connections, params, now, agents = null, goal = null, vercelSignIn = false }: { connections: Connection[]; params: URLSearchParams; now: number; agents?: number | null; goal?: CheckKind | null; vercelSignIn?: boolean }) {
  const [linking, setLinking] = useState(false);
  const gh = live(connections, "github");
  const vc = live(connections, "vercel");
  const ghState = stepState(connections, "github");
  const vcState = stepState(connections, "vercel");
  const ghActive = gh.some((c) => c.status === "active");
  const vcActive = vc.some((c) => c.status === "active");
  // One primary per first screen (B16): the goal's button, else this row for a Vercel sign-in, else the agent
  // banner's while no agent is connected. This row is primary only when nothing above it is.
  const showAgent = agents === 0;
  const rowPrimary = !goal && !vcActive && (vercelSignIn || !showAgent);
  // After any first sync, steps drop their per-account rows to one line; the accounts live in Settings.
  const compact = [...gh, ...vc].some(isSynced);
  const brief = (list: Connection[], full: string): ReactNode => {
    if (!compact || !list.length) return full;
    const done = list.filter(isSynced).length;
    const errored = list.filter((c) => c.status === "errored").length;
    return (
      <>
        {done} of {list.length} {list.length === 1 ? "account" : "accounts"} synced{errored ? `, ${errored} ${errored === 1 ? "needs" : "need"} attention` : ""}.{" "}
        <Link href="/app/settings" className="text-fg underline decoration-line-3 underline-offset-4 hover:decoration-fg">
          Settings
        </Link>
      </>
    );
  };

  const error = params.get("error");
  const githubNotice = params.get("github");

  const confirmGithub = async () => {
    setLinking(true);
    await authClient.linkSocial({ provider: "github", callbackURL: "/app" });
    setLinking(false);
  };

  return (
    <section aria-labelledby="setup-title" className="mb-12">
      <SectionTitle id="setup-title">
        Setup
      </SectionTitle>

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

      <div className={surface}>
        {goal ? (
          // The check they came for, while the account has no jobs. The agent does it first (D2); the form is the fallback.
          <div className="flex flex-col gap-3 border-b border-line-1 px-4 py-5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-6">
            <p className="min-w-0 text-[16px] leading-[1.3] font-medium text-balance text-fg">You came to watch {GOAL_WORDS[goal]}.</p>
            <CopyForAgent
              prompt={goalPrompt(goal)}
              label="Have your agent do it"
              button={`font-medium ${buttonStyles.primaryTone}`}
              className="shrink-0 sm:-my-1.5"
            >
              {goal === "json" ? (
                <Link href={`/app/jobs?add=${goal}`} className="text-[14px] text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg hover:decoration-fg">
                  Or add it here
                </Link>
              ) : null}
            </CopyForAgent>
          </div>
        ) : null}
        <ol>
          <Step
            state={vcState}
            title="Connect a host"
            note={brief(vc, vercelSignIn ? VERCEL_SIGN_IN_NOTE : "Vercel, read-only. Projects, deploys and schedules join the map.")}
            accounts={compact ? undefined : vc}
            now={now}
            action={
              <Link href={VERCEL_START} className={vcActive ? buttonStyles.ghost : rowPrimary ? buttonStyles.primary : buttonStyles.secondary}>
                {vcActive ? "Add another" : "Connect Vercel"}
              </Link>
            }
          />
          <Step
            state="todo"
            title="Or watch any URL"
            note="Any site, on any host. Spooky loads it on a schedule and tells you when it stops answering."
            now={now}
            action={
              <Link href={URL_START} className={buttonStyles.secondary}>
                Add a URL
              </Link>
            }
          />
          <Step
            state="todo"
            title="Or have your agent set it up"
            note="Paste one line into your coding agent. It adds check-ins and checks on any host."
            now={now}
            action={<CopyForAgent prompt={SETUP_PROMPT} label="Copy the setup line" button={buttonStyles.secondary} />}
          />
          <Step
            state={ghState}
            title={
              <>
                Install on GitHub so your agent can fix
                <span className="ml-2 align-baseline font-mono text-[12px] font-normal text-fg-3">Optional</span>
              </>
            }
            note={brief(gh, "Setup is done without it. The fix job needs it: you choose the repos on GitHub, and Spooky can start your fix workflow there.")}
            accounts={compact ? undefined : gh}
            now={now}
            action={
              <a href={GITHUB_START} className={ghActive ? buttonStyles.ghost : buttonStyles.secondary}>
                {ghActive ? "Add another" : "Install on GitHub"}
              </a>
            }
          />
        </ol>
      </div>
    </section>
  );
}
