import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { Suspense } from "react";
import { getDb, schema } from "@/db";
import { arrivalFor } from "@/lib/analytics/usage";
import { getAuth } from "@/lib/auth";
import { vercelIntegrationConfig } from "@/lib/env";
import { connectionCountFor, homeScreen, liveKeyCountFor, providerIdsFor, signInMethod, type HomeScreen } from "@/lib/home-screen";
import { vercelInstallStartUrl } from "@/lib/vercel-install-url";
import { jobIsWatched } from "@/lib/job-watched";
import { ConnectFirst } from "./connect-first";
import { ExampleRow } from "./example-row";
import { NowView } from "./now-view";

export const metadata = { title: "Now" };

/**
 * The link tag the person first arrived with, and whether they signed in with Vercel, and whether they have a watched job yet: one that is not
 * retired and that Spooky watches (src/lib/job-watched.ts). Only that hides the setup card. Never breaks the page.
 */
async function firstRun(): Promise<{ ref: string | null; path: string | null; hasJobs: boolean; signedInWithVercel: boolean; screen: HomeScreen }> {
  try {
    const session = await getAuth().api.getSession({ headers: await headers() });
    if (!session) return { ref: null, path: null, hasJobs: false, signedInWithVercel: false, screen: "home" };
    const [arrival, jobs, providerIds, connections, keys] = await Promise.all([
      arrivalFor(session.user.id),
      getDb()
        .select({ status: schema.checkinJobs.status, source: schema.checkinJobs.source, evidenceState: schema.checkinJobs.evidenceState })
        .from(schema.checkinJobs)
        .where(eq(schema.checkinJobs.userId, session.user.id)),
      providerIdsFor(session.user.id),
      connectionCountFor(session.user.id),
      liveKeyCountFor(session.user.id),
    ]);
    return {
      ref: arrival?.ref ?? null,
      path: arrival?.path ?? null,
      hasJobs: jobs.some(jobIsWatched),
      signedInWithVercel: signInMethod(providerIds) === "vercel",
      screen: homeScreen({ providerIds, connections, jobs: jobs.length, keys, canInstall: Boolean(vercelIntegrationConfig()) }),
    };
  } catch {
    return { ref: null, path: null, hasJobs: false, signedInWithVercel: false, screen: "home" };
  }
}

async function Now() {
  const first = await firstRun();
  if (first.screen === "connect-vercel") return <ConnectFirst />;
  return <NowView firstRef={first.ref} firstPath={first.path} hasJobs={first.hasJobs} signedInWithVercel={first.signedInWithVercel} installUrl={vercelIntegrationConfig() ? vercelInstallStartUrl("h7") : null} example={<ExampleRow />} />;
}

export default function NowPage() {
  return (
    <div className="max-w-5xl">
      <Suspense fallback={<p className="text-[14px] text-fg-3">Loading…</p>}>
        <Now />
      </Suspense>
    </div>
  );
}
