"use client";
/**
 * Settings: the accounts Spooky reads, where alerts go, what is not watched, the homepage feed, product emails,
 * ways to sign in, your data, and the pages that left the rail. Read only toward your accounts.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import {
  ErrorLine,
  List,
  Meter,
  PageHeader,
  SectionTitle,
  buttonStyles,
} from "@/components/ui";
import { ConnectionState } from "../connection-state";
import { apiPost, formatInt, useApi } from "@/components/use-api";
import { AppFooter } from "@/components/app-footer";
import { MarketingToggle } from "../marketing-emails";
import { PublicFeedToggle } from "../public-feed-toggle";
import { MORE } from "../rail";
import { SignInWays, type Identity } from "./sign-in-ways";
import { Stopped } from "./stopped";
import { VercelConnect } from "./vercel-connect";
import { CloudflareConnect } from "./cloudflare-connect";
import { NETLIFY_DISCONNECT_COPY, NetlifyConnect } from "./netlify-connect";
import { Channels, type Channel } from "./channels";
import { PROMISES } from "./promises";
import { AlertLevel } from "./alert-level";
import { authClient } from "@/lib/auth-client";
import {
  PROVIDER,
  connectableProviders,
  connectError,
  fixFor,
  isRunning as running,
  runningPercent,
  statusLabel,
  progressLine,
  statusWord,
  type Connection,
} from "../connection-model";

const GITHUB_NOTICE: Record<string, string> = {
  requested:
    "Install requested. An owner of that organization approves it on GitHub.",
  confirm:
    "Add the GitHub account that made the install. Signing in to it proves the install is yours; it then links on its own.",
};

export function SettingsView({ integrationEnabled, vercelSignInEnabled, netlifyAvailable = false }: { integrationEnabled: boolean; vercelSignInEnabled: boolean; netlifyAvailable?: boolean }) {
  const params = useSearchParams();
  const conns = useApi<{ connections: Connection[] }>("/api/v1/connections", {
    pollMs: (d) => (d?.connections.some((c) => running(c.sync)) ? 3000 : null),
  });
  const router = useRouter();
  const me = useApi<{ user?: { email: string }; signInIdentities?: Identity[] }>("/api/v1/me");
  const channels = useApi<{ channels: Channel[] }>("/api/v1/alert-channels");
  const [otherAccountDismissed, setOtherAccountDismissed] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  // Setup on Today links here with ?vercel=open so the form is already open.
  const [vercelOpen, setVercelOpen] = useState(() => params.get("vercel") === "open");
  const [cloudflareOpen, setCloudflareOpen] = useState(false);
  const [netlifyOpen, setNetlifyOpen] = useState(false);
  // The clock is read in an effect, once per refresh: never Date.now() during render.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), [conns.data]);

  const error = params.get("error");
  const connected = params.get("connected");
  const githubNotice = params.get("github");

  /** A second (or third) GitHub login. Sign-in scopes only; installs under it link on their own. */
  const addGithubAccount = async () => {
    setLinking(true);
    await authClient.linkSocial({
      provider: "github",
      callbackURL: "/app/settings",
      errorCallbackURL: "/login-message",
    });
    setLinking(false);
  };

  const revoke = async (id: string) => {
    setBusy(id);
    const r = await apiPost<{ revoked: { provider?: Connection["provider"]; providerRevoked?: boolean } }>(
      `/api/v1/connections/${id}/revoke`,
    );
    setBusy(null);
    setConfirming(null);
    if (!r.ok) setNotice(r.error ?? "Revoke failed");
    else if (r.data?.revoked.provider === "netlify") setNotice(NETLIFY_DISCONNECT_COPY);
    else if (r.data?.revoked.providerRevoked === false) {
      setNotice(
        "Revoked here. The provider did not confirm; remove access in its settings too.",
      );
    }
    await conns.reload();
  };

  const sync = async (id: string) => {
    setBusy(id);
    const r = await apiPost(`/api/v1/connections/${id}/sync`);
    setBusy(null);
    if (!r.ok) setNotice(r.error ?? "Sync did not start");
    await conns.reload();
  };

  const list = conns.data?.connections ?? [];
  const hasInbox = list.some(
    (c) => c.provider === "gmail" && c.status !== "revoked",
  );
  const hasGithub = list.some(
    (c) => c.provider === "github" && c.status !== "revoked",
  );
  const hasVercel = list.some(
    (c) => c.provider === "vercel" && c.status !== "revoked",
  );
  const hasCloudflare = list.some(
    (c) => c.provider === "cloudflare" && c.status !== "revoked",
  );
  const hasNetlify = list.some(
    (c) => c.provider === "netlify" && c.status !== "revoked",
  );
  const otherAccount =
    connected === "gmail" &&
    params.get("identity") === "other_account" &&
    !otherAccountDismissed;

  return (
    <>
      <PageHeader title="Settings" lede={PROMISES.accounts} />

      {error ? (
        <p className="mb-4 text-[14px] text-amber">{connectError(error)}</p>
      ) : null}
      {githubNotice && GITHUB_NOTICE[githubNotice] ? (
        <p className="mb-4 text-[14px] text-fg-2">
          {GITHUB_NOTICE[githubNotice]}
        </p>
      ) : null}
      {otherAccount ? (
        <div
          role="status"
          className="mb-4 flex items-start gap-3 text-[14px] text-amber"
        >
          <p className="max-w-[66ch] text-pretty">
            That Google account already signs in to a different Spooky Particles
            account. The inbox is connected here; merging accounts is coming.
          </p>
          <button
            type="button"
            className="-mt-1 inline-flex h-8 shrink-0 items-center rounded-lg px-2 text-fg-2 hover:text-fg"
            onClick={() => setOtherAccountDismissed(true)}
          >
            Dismiss
          </button>
        </div>
      ) : null}
      {connected && !error && !otherAccount ? (
        <p className="mb-4 text-[14px] text-fg-2">
          {connected === "vercel" && params.get("replaced") === "1"
            ? "Connected through Vercel. Your pasted token was retired, since the integration reads the same projects."
            : `${connected === "gmail" ? "Gmail" : connected === "vercel" ? "Vercel" : "GitHub"} connected. ${PROMISES.connected}`}
        </p>
      ) : null}
      {notice ? <p className="mb-4 text-[14px] text-amber">{notice}</p> : null}
      {conns.error ? <ErrorLine message={conns.error} /> : null}
      {conns.loading ? <p className="text-[16px] text-fg-2">Loading…</p> : null}

      {conns.data ? (
        <ConnectionsList
          list={list}
          providers={connectableProviders({ netlifyAvailable }).filter((provider) => MAIN.includes(provider) || provider === "gmail")}
          integration={integrationEnabled}
          unfolded={{ vercel: vercelOpen, cloudflare: cloudflareOpen, netlify: netlifyOpen }}
          now={now ?? 0}
          busy={busy}
          confirming={confirming}
          onConfirm={setConfirming}
          onRevoke={revoke}
          onSync={sync}
          actions={{
            github: (
              <>
                <button
                  type="button"
                  className={buttonStyles.ghost}
                  disabled={linking}
                  onClick={addGithubAccount}
                >
                  {linking ? "Redirecting…" : "Add GitHub account"}
                </button>
                <a
                  href="/api/connect/github/start"
                  className={
                    hasGithub ? buttonStyles.secondary : buttonStyles.primary
                  }
                >
                  Install on GitHub
                </a>
              </>
            ),
            vercel: (
              <>
                {integrationEnabled ? (
                  <a href="/api/connect/vercel/start" className={hasVercel ? buttonStyles.secondary : buttonStyles.primary}>
                    Install on Vercel
                  </a>
                ) : null}
                <button
                  type="button"
                  className={!integrationEnabled && hasGithub && !hasVercel ? buttonStyles.primary : buttonStyles.secondary}
                  aria-expanded={vercelOpen}
                  onClick={() => setVercelOpen((v) => !v)}
                >
                  {integrationEnabled ? "Add a read token" : hasVercel ? "Add another token" : "Add a Vercel token"}
                </button>
              </>
            ),
            cloudflare: (
              <button
                type="button"
                className={buttonStyles.secondary}
                aria-expanded={cloudflareOpen}
                onClick={() => setCloudflareOpen((v) => !v)}
              >
                {hasCloudflare ? "Add another token" : "Add Cloudflare token"}
              </button>
            ),
            ...(netlifyAvailable ? { netlify: (
              <button
                type="button"
                className={buttonStyles.secondary}
                aria-expanded={netlifyOpen}
                onClick={() => setNetlifyOpen((value) => !value)}
              >
                {hasNetlify ? "Add another token" : "Add Netlify token"}
              </button>
            ) } : {}),
            gmail: (
              <a href="/api/connect/gmail/start" className={buttonStyles.secondary}>
                {hasInbox ? "Add another inbox" : "Add Gmail inbox"}
              </a>
            ),
          }}
          panels={{
            vercel: (
              <VercelConnect
                open={vercelOpen}
                onConnected={() => conns.reload()}
                onClose={() => setVercelOpen(false)}
              />
            ),
            cloudflare: (
              <CloudflareConnect open={cloudflareOpen} onConnected={() => conns.reload()} onClose={() => setCloudflareOpen(false)} />
            ),
            ...(netlifyAvailable ? { netlify: (
              <NetlifyConnect open={netlifyOpen} onConnected={() => conns.reload()} onClose={() => setNetlifyOpen(false)} />
            ) } : {}),
          }}
        />
      ) : null}

      {conns.data ? (
        <div className="mt-14">
          <AlertLevel channelCount={(channels.data?.channels ?? []).filter((c) => c.enabled && (c.kind as string) !== "github").length} />
        </div>
      ) : null}
      {conns.data ? (
        <div className="mt-14">
          <Channels list={channels.data?.channels ?? []} loading={channels.loading} onChanged={() => channels.reload()} onNotice={setNotice} />
        </div>
      ) : null}
      {conns.data ? <Stopped now={now ?? 0} /> : null}
      {conns.data ? (
        <div className="mt-14 grid gap-6">
          <PublicFeedToggle privacy={PROMISES.feed} />
          <MarketingToggle consent={PROMISES.marketing} />
        </div>
      ) : null}
      {me.data?.signInIdentities && (vercelSignInEnabled || me.data.signInIdentities.length > 0) ? (
        <SignInWays identities={me.data.signInIdentities.filter((identity) => identity.provider !== "vercel" || vercelSignInEnabled)} now={now ?? 0} vercelEnabled={vercelSignInEnabled} />
      ) : null}
      {conns.data ? <YourData /> : null}
      {conns.data ? (
        <MorePages />
      ) : null}
      {me.data?.user ? (
        <AppFooter
          email={me.data.user.email}
          className="mt-14 md:hidden"
          onSignOut={async () => {
            await authClient.signOut();
            router.push("/");
          }}
        />
      ) : null}
    </>
  );
}

export function MorePages() {
  return (
    <section aria-labelledby="more-title" className="mt-14">
      <SectionTitle id="more-title">More pages</SectionTitle>
      <ul className="border-t border-line-1">
        {MORE.map((m) => (
          <li key={m.href} className="border-b border-line-1">
            <Link href={m.href} className="group -mx-2 flex min-h-12 items-center gap-4 rounded-lg px-2 py-2.5 outline-none transition-colors hover:bg-raised focus-visible:ring-2 focus-visible:ring-fg/40">
              <span className="flex-1 text-[14px] text-fg">{m.label}</span>
              <svg viewBox="0 0 16 16" aria-hidden className="size-3.5 shrink-0 text-fg-3 transition-colors group-hover:text-fg" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Everything Spooky holds about the account, as one JSON file. The same call an agent makes: POST /api/v1/export. */
export function YourData() {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const download = async () => {
    setState("busy");
    try {
      const res = await fetch("/api/v1/export", { method: "POST", credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "spooky-particles-export.json";
      a.click();
      URL.revokeObjectURL(url);
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <section aria-labelledby="data-title" className="mt-14">
      <SectionTitle
        id="data-title"
        action={
          <button type="button" className={buttonStyles.secondary} disabled={state === "busy"} onClick={() => void download()}>
            {state === "busy" ? "Preparing…" : "Download my data"}
          </button>
        }
      >
        Your data
      </SectionTitle>
      <p className="-mt-2 max-w-[62ch] text-[14px] leading-[1.5] text-pretty text-fg-2">
        {PROMISES.download}
      </p>
      {state === "failed" ? <p className="mt-2 text-[14px] text-red">The export didn&apos;t download. Try again.</p> : null}
    </section>
  );
}

const LEAD: Partial<Record<Connection["provider"], string>> = {
  github: PROMISES.githubScope,
  cloudflare: PROMISES.cloudflareLead,
  gmail: PROMISES.gmailScope,
  netlify: "Netlify tokens are full-access. Spooky sends only 3 GET requests.",
};

/** One visible read-only line per provider; the rest of what Spooky reads sits behind a native disclosure. */
function ProviderPromises({ provider, integration, unfolded }: { provider: Connection["provider"]; integration: boolean; unfolded: boolean }) {
  // With the Vercel install on, its scope line leads and the token sentence folds.
  const read = PROMISES.vercelRead;
  const [vercelLead, vercelFolded] = integration ? [PROMISES.vercelScope, read] : [read, null];
  const lead = provider === "vercel" ? vercelLead : LEAD[provider];
  if (!lead) return null;
  const more: (string | null)[] =
    provider === "github" ? [PROMISES.empty]
    : provider === "vercel" ? [vercelFolded, PROMISES.vercelRole, PROMISES.vercelGet, PROMISES.vercelSchedule, PROMISES.vercelValues, PROMISES.vercelToken]
    : provider === "cloudflare" ? [PROMISES.cloudflareEdit, PROMISES.cloudflareRefuse, PROMISES.cloudflareToken]
    : provider === "netlify" ? [NETLIFY_DISCONNECT_COPY]
    : [];
  const rest = more.filter((m): m is string => Boolean(m));
  return (
    <div className="-mt-2 mb-4 text-[14px] leading-[1.5] text-pretty text-fg-2">
      <p>{lead}</p>
      {rest.length ? (
        <details className="mt-1" open={unfolded}>
          <summary className="min-h-8 cursor-pointer py-1 text-fg-3 hover:text-fg">What Spooky reads</summary>
          {rest.map((r) => <p key={r} className="mt-1">{r}</p>)}
        </details>
      ) : null}
    </div>
  );
}

const ORDER: Connection["provider"][] = [
  "github",
  "vercel",
  "supabase",
  "cloudflare",
  "netlify",
  "gmail",
];
/** The accounts Spooky watches projects through. Gmail is an optional extra, listed after Cloudflare. */
export const MAIN: Connection["provider"][] = ["github", "vercel", "supabase", "cloudflare", "netlify"];
/** Providers that get a section even before anything is connected: the way in lives beside the rows. */
const ALWAYS: Connection["provider"][] = ["github", "gmail", "vercel", "cloudflare", "netlify"];

export function providerStatus(provider: Connection["provider"], rows: Connection[]) {
  const accounts = rows.filter((c) => c.status !== "revoked");
  if (!accounts.length) return "not connected";
  const stuck = accounts.map(statusWord).find((w) => w === "paused" || w === "stopped");
  if (stuck) return stuck;
  if (provider === "gmail") return accounts.length === 1 ? "1 inbox" : `${formatInt(accounts.length)} inboxes`;
  if (accounts.length > 1) return `${formatInt(accounts.length)} accounts`;
  return provider === "github" ? "1 account" : statusLabel(accounts[0]);
}

/** The connection rows, grouped by provider, each section with its own way in. Presentational: the view owns data and actions. */
export function ConnectionsList({
  list,
  providers = ORDER,
  summary = true,
  now,
  busy,
  confirming,
  onConfirm,
  onRevoke,
  onSync,
  actions = {},
  panels = {},
  integration = false,
  unfolded = {},
}: {
  list: Connection[];
  /** Vercel's one-click install is on, so its scope line shows. */
  integration?: boolean;
  /** Providers whose token form is open: their notices open with it, so a person pasting a token reads them. */
  unfolded?: Partial<Record<Connection["provider"], boolean>>;
  /** Which provider sections to draw, in this order. Default: all of them. */
  providers?: Connection["provider"][];
  /** The "needs you" line on top. Off for a second list on the same page. */
  summary?: boolean;
  now: number;
  busy: string | null;
  confirming: string | null;
  onConfirm: (id: string | null) => void;
  onRevoke: (id: string) => void;
  onSync: (id: string) => void;
  /** The connect buttons per provider, rendered beside the section title. */
  actions?: Partial<Record<Connection["provider"], ReactNode>>;
  /** A panel a section opens under its title (the Vercel token steps). */
  panels?: Partial<Record<Connection["provider"], ReactNode>>;
}) {
  const groups = ORDER.filter((p) => providers.includes(p)).map((p) => ({
    provider: p,
    rows: list.filter((c) => c.provider === p),
  })).filter((g) => g.rows.length || ALWAYS.includes(g.provider));
  const hurt = summary ? list.filter((c) => c.status === "errored") : [];
  return (
    <div className="flex flex-col gap-10">
      {hurt.length ? (
        <p className="-mt-4 flex items-baseline gap-2.5 text-[14px] text-pretty text-fg">
          <span
            aria-hidden
            className="size-[7px] shrink-0 -translate-y-px self-center rounded-full bg-amber"
          />
          <span>
            {hurt.length === 1 ? "1 needs you: " : `${hurt.length} need you: `}
            {hurt.map((c, i) => (
              <span key={c.id}>
                {i ? ", " : ""}
                <span className="font-mono">{c.display}</span>
                <span className="text-fg-2">
                  {" "}
                  (
                  {(c.statusReason ?? "needs attention")
                    .replace(/\.$/, "")
                    .replace(/\. .*$/, "")
                    .replace(/^./, (ch) => ch.toLowerCase())}
                  )
                </span>
                <FixLink c={c} />
              </span>
            ))}
          </span>
        </p>
      ) : null}
      {groups.map((g) => (
        <section key={g.provider} id={g.provider} aria-labelledby={`conn-${g.provider}`}>
          <SectionTitle
            id={`conn-${g.provider}`}
            count={`· ${providerStatus(g.provider, g.rows)}`}
            action={
              actions[g.provider] ? (
                <div className="flex flex-wrap items-center gap-2">
                  {actions[g.provider]}
                </div>
              ) : undefined
            }
          >
            {PROVIDER[g.provider]}
          </SectionTitle>
          <ProviderPromises provider={g.provider} integration={integration} unfolded={Boolean(unfolded[g.provider])} />
          {panels[g.provider]}
          {g.rows.length ? (
            <List plain>
              {g.rows.map((c) => (
                <ConnectionRow
                  key={c.id}
                  c={c}
                  now={now}
                  busy={busy === c.id}
                  confirming={confirming === c.id}
                  onConfirm={onConfirm}
                  onRevoke={onRevoke}
                  onSync={onSync}
                />
              ))}
            </List>
          ) : null}
        </section>
      ))}
    </div>
  );
}

function ConnectionRow({
  c,
  now,
  busy,
  confirming,
  onConfirm,
  onRevoke,
  onSync,
}: {
  c: Connection;
  now: number;
  busy: boolean;
  confirming: boolean;
  onConfirm: (id: string | null) => void;
  onRevoke: (id: string) => void;
  onSync: (id: string) => void;
}) {
  const percent = runningPercent(c);
  const fix = fixFor(c);
  const revoked = c.status === "revoked";

  return (
    <li className="border-b border-line-1 px-4 py-3 last:border-b-0 sm:flex sm:items-start sm:gap-x-6 sm:px-6">
      <div className={`min-w-0 flex-1 ${revoked ? "opacity-60" : ""}`}>
        <div className="flex h-8 min-w-0 items-center gap-1" title={c.statusReason ?? c.sync?.error ?? undefined}>
          <span className="truncate font-mono text-[14px] text-fg">{c.display}</span>
          <CopyButton value={c.display} />
          <span aria-hidden className="mx-1 text-fg-3">·</span>
          {percent !== null ? (
            <span className="num text-[14px] text-fg-2">{percent}%</span>
          ) : (
            <ConnectionState c={c} now={now} />
          )}
        </div>
        {c.status === "active" && (c.sync?.paused || c.sync?.error) ? (
          <p className="mt-1 text-[13px] leading-[1.5] text-pretty text-fg-2">{progressLine(c)}</p>
        ) : null}
        {percent !== null ? (
          <div className="mt-2 max-w-sm">
            <Meter percent={percent} label={`${c.display} sync progress`} />
          </div>
        ) : null}
      </div>
      {revoked ? (
        <span aria-hidden className="hidden sm:block sm:w-44" />
      ) : (
        <div className="mt-2 flex min-h-11 flex-wrap items-center justify-end gap-2 sm:mt-0 sm:h-8 sm:min-h-0 sm:w-44 sm:flex-nowrap">
          {fix ? (
            <a href={fix.href} {...(fix.external ? { target: "_blank", rel: "noreferrer" } : {})} className={buttonStyles.secondary}>
              {fix.label}
            </a>
          ) : null}
          {c.status === "active" && !confirming ? (
            <button
              type="button"
              className={buttonStyles.ghost}
              disabled={busy || running(c.sync)}
              aria-label={
                running(c.sync) ? `${c.display} is syncing` : undefined
              }
              onClick={() => onSync(c.id)}
            >
              {busy ? "Starting…" : "Sync now"}
            </button>
          ) : null}
          {confirming ? (
            <>
              <button
                type="button"
                className={buttonStyles.ghost}
                onClick={() => onConfirm(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`${buttonStyles.danger} text-red`}
                disabled={busy}
                onClick={() => onRevoke(c.id)}
              >
                {c.provider === "github"
                  ? "Uninstall from GitHub"
                  : "Confirm revoke"}
              </button>
            </>
          ) : (
            <button
              type="button"
              className={buttonStyles.quietDanger}
              onClick={() => onConfirm(c.id)}
            >
              Revoke
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** " Reconnect": the fix for a broken connection, inline after its reason. Nothing when none. */
function FixLink({ c }: { c: Connection }) {
  const fix = fixFor(c);
  if (!fix) return null;
  return (
    <>
      {" "}
      <a href={fix.href} {...(fix.external ? { target: "_blank", rel: "noreferrer" } : {})} className="underline decoration-line-3 underline-offset-4 hover:decoration-fg">
        {fix.label}
      </a>
    </>
  );
}
