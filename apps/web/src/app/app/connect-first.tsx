import { buttonStyles } from "@/components/ui";
import { vercelInstallStartUrl } from "@/lib/vercel-install-url";

/** The Settings form for a pasted token, same target as onboarding's VERCEL_START. */
const TOKEN_START = "/app/settings?vercel=open#vercel";

/** Attributes installs started from this screen, the way the homepage uses "h7". */
export const CONNECT_FIRST_REF = "cf1";

/**
 * The first screen after signing in with Vercel, with nothing connected yet (src/lib/home-screen.ts): one outcome,
 * one primary action (the install path), one quiet link (the pasted token).
 */
export function ConnectFirst() {
  return (
    <section aria-labelledby="connect-first-title" className="flex flex-col items-start gap-6 pt-4 sm:pt-10">
      <h1 id="connect-first-title" className="max-w-[18ch] text-[32px] leading-[1.1] font-medium tracking-[-0.02em] text-balance text-fg">
        Spooky watches your Vercel crons and deploys.
      </h1>
      <div className="flex w-full flex-col items-start gap-3 sm:w-auto">
        <a href={vercelInstallStartUrl(CONNECT_FIRST_REF)} className={`w-full ${buttonStyles.primary} sm:w-auto`}>
          Connect Vercel
        </a>
        <a href={TOKEN_START} className="inline-flex min-h-11 items-center text-[14px] text-fg-2 underline decoration-line-3 underline-offset-4 hover:text-fg hover:decoration-fg sm:min-h-9">
          Paste a token instead
        </a>
      </div>
    </section>
  );
}
