"use client";
import Link from "next/link";
import { useEffect, useId, useState, type JSX, type ReactNode } from "react";
import { buttonStyles } from "@/components/ui";
import { LAST_SIGN_IN, readLastSignIn as readLast, touch, useSignedInTouch } from "@/lib/analytics/client";
import { authClient } from "@/lib/auth-client";
import { safeReturnTo } from "@/lib/sign-in-notice";

type Provider = "github" | "google" | "vercel";

function writeLast(p: Provider) {
  try {
    window.localStorage.setItem(LAST_SIGN_IN, p);
  } catch {
    /* storage blocked: the label just won't show next time */
  }
}

/** The sign-in state every surface shares: the session, the last provider used here, and go(). */
function useSignIn(vercelEnabled: boolean, preferredReturnTo?: string) {
  const { data: session, isPending } = authClient.useSession();
  const [busy, setBusy] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Provider | null>(null);
  const [returnTo, setReturnTo] = useState("/app");
  useEffect(() => {
    const l = readLast();
    setLast(l === "vercel" && !vercelEnabled ? null : l);
    const preferred = safeReturnTo(preferredReturnTo ?? null);
    if (preferred) {
      setReturnTo(preferred);
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const value = safeReturnTo(params.get("returnTo"));
    if (value) setReturnTo(value);
  }, [preferredReturnTo, vercelEnabled]);

  const go = async (provider: Provider) => {
    setBusy(provider);
    setError(null);
    writeLast(provider);
    touch("signin_clicked", { provider });
    const r = await authClient.signIn.social({
      provider,
      callbackURL: returnTo,
      ...(vercelEnabled ? { errorCallbackURL: "/" } : {}),
    });
    if (r?.error) setError("Sign-in didn't start. Try again.");
    setBusy(null);
  };
  return { signedIn: !isPending && Boolean(session), busy, error, last, returnTo, go };
}

const NAME: Record<Provider, string> = { github: "GitHub", vercel: "Vercel", google: "Google" };
const MARK: Record<Provider, () => JSX.Element> = { github: GitHubMark, vercel: VercelMark, google: GoogleMark };

/**
 * All three ways in, GitHub first. Any of them can start a new account; one email on two providers
 * never joins on its own (account_not_linked). `large` is the landing page’s 44px buttons; elsewhere the app's 32px controls. `inline` lets the
 * buttons join the parent's flex row, with errors on a line of their own. `lead` is the landing page's
 * block (D41): Continue with GitHub beside `extra` (Copy for your agent), the rest behind "Other ways to sign in".
 */
export function SignIn({ large = false, ink = false, inline = false, vercelEnabled = false, lead = false, extra = null, moreExtra = null, returnTo: preferredReturnTo }: { large?: boolean; ink?: boolean; inline?: boolean; vercelEnabled?: boolean; lead?: boolean; extra?: ReactNode; moreExtra?: ReactNode; returnTo?: string }) {
  const ownLine = inline ? " order-last basis-full text-center max-[820px]:text-left" : "";
  const size = large ? " max-sm:w-full sm:h-11! sm:px-5! sm:text-t3!" : "";
  const primary = ink ? buttonStyles.ink : buttonStyles.primary;
  const { signedIn, busy, error, last, returnTo, go } = useSignIn(vercelEnabled, preferredReturnTo);
  const [more, setMore] = useState(false);
  const moreId = useId();
  useSignedInTouch();

  if (signedIn) {
    return (
      <Link href={returnTo} className={primary + size}>
        Open Spooky Particles
      </Link>
    );
  }

  const all: Provider[] = vercelEnabled ? ["github", "vercel", "google"] : ["github", "google"];
  const order = all;
  const label = (p: Provider) => (busy === p ? "Redirecting…" : `Continue with ${NAME[p]}`);

  if (lead) {
    const others = all.filter((p) => p !== "github");
    return (
      <div className="flex w-full flex-col items-stretch gap-3 min-[821px]:w-auto min-[821px]:items-start">
        <div className="flex w-full flex-col items-stretch gap-3 min-[821px]:w-auto min-[821px]:flex-row min-[821px]:items-center min-[821px]:gap-2.5">
          <button type="button" className={primary + size} disabled={busy !== null} onClick={() => go("github")}>
            <GitHubMark />
            {label("github")}
            {last === "github" && busy !== "github" ? <span className="font-normal opacity-70">· last time</span> : null}
          </button>
          {extra}
        </div>
        {others.length || moreExtra ? (
          <>
            <button type="button" aria-expanded={more} aria-controls={moreId} className="inline-flex min-h-11 items-center self-start font-mono text-t1 text-fg-2 underline-offset-4 hover:text-fg hover:underline" onClick={() => setMore((m) => !m)}>
              Other ways to sign in
            </button>
            <div id={moreId} hidden={!more} className="flex flex-wrap items-center gap-2">
              {others.map((p) => {
                const M = MARK[p];
                return (
                  <button key={p} type="button" className={buttonStyles.secondary} disabled={busy !== null} onClick={() => go(p)}>
                    <M />
                    {label(p)}
                    {last === p && busy !== p ? <span className="font-normal text-fg-2">· last time</span> : null}
                  </button>
                );
              })}
              {moreExtra}
            </div>
          </>
        ) : null}
        {error ? <p className="text-t2 text-red">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className={inline ? "contents" : undefined}>
      <div className="flex flex-wrap items-center gap-2">
        {order.map((p, i) => {
          const M = MARK[p];
          return (
            <button key={p} type="button" className={(i === 0 ? primary : buttonStyles.secondary) + size} disabled={busy !== null} onClick={() => go(p)}>
              <M />
              {label(p)}
              {last === p && busy !== p ? <span className={i === 0 ? "font-normal opacity-70" : "font-normal text-fg-2"}>· last time</span> : null}
            </button>
          );
        })}
      </div>
      {error ? <p className={"mt-3 text-t2 text-red" + ownLine}>{error}</p> : null}
    </div>
  );
}

/**
 * The top bar's way in, visible at every scroll position. Signed in: open the app. A provider used
 * here before: one tap continues with it. Otherwise "Sign in" jumps to the ways in on the page.
 */
export function NavSignIn({ vercelEnabled = false, target = "#sign-in" }: { vercelEnabled?: boolean; target?: string }) {
  const { signedIn, busy, error, last, returnTo, go } = useSignIn(vercelEnabled);
  const cls = `${buttonStyles.secondary} max-[400px]:px-3`;
  if (signedIn) return <Link href={returnTo} className={cls}>Open app</Link>;
  if (!last) return <a href={target} className={cls}>Get started</a>;
  const M = MARK[last];
  return (
    <>
      <button type="button" className={cls} disabled={busy !== null} onClick={() => go(last)} aria-label={`Continue with ${NAME[last]}`}>
        <M />
        {busy ? "Redirecting…" : error ? "Try again" : <><span className="max-sm:hidden">Continue with {NAME[last]}</span><span className="sm:hidden">{NAME[last]}</span></>}
      </button>
      <span role="status" className="sr-only">{error ?? ""}</span>
    </>
  );
}

function VercelMark() {
  return <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden><path d="M8 1 16 15H0L8 1Z" /></svg>;
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-4" fill="currentColor" aria-hidden>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

/** Google's "G" in its own colors, as its sign-in branding guidelines require. */
function GoogleMark() {
  return (
    <svg viewBox="0 0 18 18" className="size-4" aria-hidden>
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}
