import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Footer, Wordmark } from "@/components/brand";
import { LiveCount, LiveFixes, type Feed } from "./_landing/live-fixes";
import { cacheLife } from "next/cache";
import { publicFeed } from "@/lib/public-fixes";
import { HeroJobLinks } from "./_landing/hero-job-links";
import { PastePrompt } from "./_landing/paste-prompt";
import { SignInNotice } from "./_landing/signin-notice";
import { Trace } from "./_landing/trace";
import { NavSignIn, SignIn } from "./sign-in";
import { buttonStyles } from "@/components/ui";
import { vercelIntegrationConfig, vercelSignInConfig } from "@/lib/env";
import { vercelInstallStartUrl } from "@/lib/vercel-integration";

/**
 * Every line of homepage copy lives here, so the headline can change in one edit (D43, direction A,
 * "the trace"). The picture is the product: our own Nov 9 failure drawn to scale, then every real
 * fix since, live. Under 150 words on screen. Claim only what is live.
 */
const COPY = {
  title: "Spooky Particles: your app breaks, your agent fixes it",
  description:
    "Spooky Particles watches your Vercel deploys and scheduled jobs, automatically hands failures to your coding agent, then checks the fix went live. Free with your own agent.",
  h1: ["Nothing you ship", "breaks quietly."],
  sub: "Spooky automatically catches the break, hands it to your agent, and checks the fix went live.",
  vercelNote: "For apps on Vercel, or any URL.",
  once: "Set it up once. Spooky runs on its own.",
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

function WaysIn({ id, vercelEnabled, installEnabled, notice = false }: { id: string; vercelEnabled: boolean; installEnabled: boolean; notice?: boolean }) {
  return (
    <div id={id} className="hero-ways">
      {notice ? (
        <Suspense fallback={null}>
          <SignInNotice />
        </Suspense>
      ) : null}
      <SignIn large ink lead vercelEnabled={vercelEnabled} extra={<PastePrompt prompt={AGENT_PROMPT} />} moreExtra={installEnabled ? <a href={vercelInstallStartUrl("h7")} className={buttonStyles.secondary}>Install on Vercel</a> : null} />
    </div>
  );
}

/** How many closed loops the strip shows. */
const STRIP_COUNT = 5;

/**
 * One cached server read for the top-bar count and the strip (about a minute, like the public API's edge cache).
 * If it throws, the page still renders, with the example and no count; that answer is kept only 30 s.
 */
async function cachedLoops(): Promise<Feed | null> {
  "use cache";
  try {
    cacheLife("minutes");
    return await publicFeed({ loop: "closed", limit: STRIP_COUNT });
  } catch (err) {
    console.error("[home] could not read the fix feed", (err as Error).message);
    cacheLife({ stale: 30, revalidate: 30, expire: 300 });
    return null;
  }
}

export default async function Landing() {
  const initial = await cachedLoops();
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
        <header className="wrap flex items-center py-2.5 max-[400px]:gap-2 sm:py-3.5">
          <Wordmark />
          <div className="ml-auto flex items-center gap-1 min-[401px]:gap-2 sm:gap-5">
            {/* Below 360 px the bar has room for the wordmark and the button only; the count stays in the strip. */}
            <div className="max-[359px]:hidden max-[400px]:[&_.pair-glyph]:hidden max-[400px]:[&_.text-fg-3]:hidden">
              <LiveCount initial={initial} />
            </div>
            <NavSignIn vercelEnabled={vercelEnabled} />
          </div>
        </header>
      </div>

      <main className="relative z-[1] flex flex-1 flex-col">
        {/* First screen: the promise, two ways in, and the incident it is built on, to scale. */}
        <section className="hero" aria-labelledby="hero-h">
          <h1 id="hero-h" className="hero-h">
            {COPY.h1[0]} <span className="block">{COPY.h1[1]}</span>
          </h1>
          <div className="hero-side">
            <p className="hero-sub">{COPY.sub}</p>
            <p className="hero-note"><strong className="hero-free">{COPY.free}</strong> {COPY.vercelNote}</p>
          </div>
          <Trace />
          <WaysIn id="sign-in" notice vercelEnabled={vercelEnabled} installEnabled={installEnabled} />
        </section>

        {/* Section two: every real fix since the feed began, from the same public feed as the count. */}
        <LiveFixes initial={initial} />

        <section id="get-started" aria-label="Get started" className="wrap close">
          <div className="close-copy">
            <p className="close-free">{COPY.free}</p>
            <p className="close-once">{COPY.once}</p>
          </div>
          <WaysIn id="closing-sign-in" vercelEnabled={vercelEnabled} installEnabled={installEnabled} />
        </section>
      </main>

      <footer className="relative z-[1] mt-auto">
        <div className="trace-rule" aria-hidden>
          <span />
        </div>
        <div className="wrap foot">
          <div className="foot-cols">
            <nav aria-label="Site" className="foot-col">
              <p className="foot-h">Spooky Particles</p>
              <a href="/setup.md">For agents</a>
              <a href="/automate-fixes">Automate fixes</a>
              <a href="/releases">Releases</a>
              <a href="/vibeops">VibeOps</a>
              <a href="/vercel-errors">Vercel error guides</a>
            </nav>
            <div className="foot-col">
              <p className="foot-h">What it watches</p>
              <HeroJobLinks />
            </div>
          </div>
          <div className="foot-studio">
            <Footer className="text-t2" />
            <p className="text-t2 text-fg-3">Not affiliated with Vercel.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
