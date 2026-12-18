import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { SiteHeader } from "@/components/site-header";
import { LiveCount, LiveFixes, type Feed } from "./_landing/live-fixes";
import { cacheLife } from "next/cache";
import { publicFeed } from "@/lib/public-fixes";
import { RECENT_FIXES, STRIP_ROWS, stripRows } from "./_landing/feed-window";
import { Watch } from "./_landing/watch";
import { Reveal } from "./_landing/reveal";
import "./_landing/home.css";
import { HomeFooterLinks } from "./_landing/home-footer-links";
import { PastePrompt } from "./_landing/paste-prompt";
import { SignInNotice } from "./_landing/signin-notice";
import { Trace } from "./_landing/trace";
import { NavSignIn, SignIn } from "./sign-in";
import { buttonStyles } from "@/components/ui";
import { vercelIntegrationConfig, vercelSignInConfig } from "@/lib/env";
import { vercelInstallStartUrl } from "@/lib/vercel-integration";

const COPY = {
  title: "Spooky Particles: cron job and deploy monitoring for agents",
  description:
    "Spooky Particles is cron job and deploy monitoring for apps built with coding agents. It watches your Vercel deploys and scheduled jobs, automatically hands failures to your coding agent, then checks the fix went live. Free with your own agent.",
  h1: ["Nothing you ship", "breaks quietly."],
  sub: "Spooky automatically sends failed deploys and missed jobs to your agent, then checks the fix went live.",
  vercelNote: "For apps on Vercel, or any URL.",
  free: "Free with your own agent.",
} as const;

const AGENT_PROMPT = "Fetch and follow the instructions at https://spookyparticles.com/setup.md to set up Spooky Particles for me.";

export const metadata: Metadata = {
  title: { absolute: COPY.title },
  description: COPY.description,
  alternates: { canonical: "/", types: { "application/rss+xml": "/fixes.xml" } },
  openGraph: { siteName: "spooky particles", type: "website", url: "./", title: COPY.title, description: COPY.description },
  twitter: { card: "summary_large_image", title: COPY.title, description: COPY.description },
};

/** Dark is the brand, and the hero is glass in a dark room, so this page stays dark. */
export const viewport: Viewport = {
  themeColor: "#070707",
  colorScheme: "dark",
};

/** WebSite JSON-LD so search shows the brand, not the domain. The names match the title tag. */
const WEBSITE_LD = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "Spooky Particles",
  alternateName: ["spooky particles", "spookyparticles.com"],
  url: "https://spookyparticles.com/",
  description: COPY.description,
  publisher: {
    "@type": "Organization",
    name: "Banana Intelligence LLC",
    url: "https://bananaintelligence.ai",
  },
};

function WaysIn({ id, vercelEnabled, installEnabled }: { id: string; vercelEnabled: boolean; installEnabled: boolean }) {
  return (
    <div id={id} className="hero-ways">
      <Suspense fallback={null}>
        <SignInNotice />
      </Suspense>
      <SignIn large ink lead vercelEnabled={vercelEnabled} extra={<PastePrompt prompt={AGENT_PROMPT} />} moreExtra={installEnabled ? <a href={vercelInstallStartUrl("h7")} className={buttonStyles.secondary}>Install on Vercel</a> : null} />
    </div>
  );
}

/** The job tally needs all causes. Go back for older closed loops only if the recent page lacks them. */
async function cachedFixes(): Promise<{ initial: Feed | null; recent: Feed | null }> {
  "use cache";
  try {
    cacheLife("minutes");
    const recent = await publicFeed({ limit: RECENT_FIXES });
    if (!recent) return { initial: null, recent: null };
    const fixes = stripRows(recent.fixes);
    const initial = fixes.length < Math.min(STRIP_ROWS, recent.loopClosed)
      ? await publicFeed({ loop: "closed", limit: STRIP_ROWS })
      : { ...recent, fixes };
    return { initial, recent };
  } catch {
    console.error("[home] could not read the fix feed");
    cacheLife({ stale: 30, revalidate: 30, expire: 300 });
    return { initial: null, recent: null };
  }
}

export default async function Landing() {
  const { initial, recent } = await cachedFixes();
  const vercelEnabled = Boolean(vercelSignInConfig());
  const installEnabled = Boolean(vercelIntegrationConfig());
  return (
    <div className="field relative isolate flex min-h-dvh flex-col overflow-x-clip">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(WEBSITE_LD).replace(/</g, "\\u003c"),
        }}
      />
      <div className="landing-bar sticky top-0 z-20 border-b border-line-1 bg-bg-deep/[0.97] backdrop-blur-md">
        {/* Below 360 px the bar has room for the wordmark and the button only; the count stays in the strip. */}
        <SiteHeader
          className="wrap flex items-center py-2.5 max-[400px]:gap-2 sm:py-3.5"
          status={
            <div className="max-[359px]:hidden">
              <LiveCount initial={initial} />
            </div>
          }
          action={<NavSignIn vercelEnabled={vercelEnabled} />}
        />
      </div>

      <main className="homepage relative z-[1] flex flex-1 flex-col tabular-nums">
        <Reveal />
        <section className="hero" aria-labelledby="hero-h">
          <h1 id="hero-h" className="hero-h">
            {COPY.h1[0]} <span className="block">{COPY.h1[1]}</span>
          </h1>
          <div className="hero-side">
            <p className="hero-sub">{COPY.sub}</p>
            <p className="hero-note"><strong className="hero-free">{COPY.free}</strong> {COPY.vercelNote}</p>
          </div>
          <Trace />
          <WaysIn id="sign-in" vercelEnabled={vercelEnabled} installEnabled={installEnabled} />
        </section>

        <Watch recent={recent} />
        <LiveFixes initial={initial} />

        <section id="get-started" aria-label="Get started" className="wrap close">
          <a id="closing-sign-in" href="#sign-in" className={buttonStyles.ink + " max-sm:w-full sm:h-11! sm:px-5! sm:text-t3!"}>Get started</a>
        </section>
      </main>

      <footer className="relative z-[1] mt-auto border-t border-line-2">
        <div className="wrap foot">
          <HomeFooterLinks />
          <p className="mt-4 flex flex-wrap gap-x-4 text-label text-fg-3">
            <span>© 2026 Banana Intelligence, LLC</span>
            <span>Not affiliated with Vercel.</span>
          </p>
        </div>
      </footer>
    </div>
  );
}
