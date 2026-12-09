import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { Suspense } from "react";
import { getDb, schema } from "@/db";
import { arrivalFor } from "@/lib/analytics/usage";
import { getAuth } from "@/lib/auth";
import { vercelIntegrationConfig } from "@/lib/env";
import { vercelInstallStartUrl } from "@/lib/vercel-install-url";
import { jobIsWatched } from "@/lib/job-watched";
import { NowView } from "./now-view";

export const metadata = { title: "Now" };

/**
 * The link tag the person first arrived with, and whether they have a watched job yet: one that is not
 * retired and that Spooky watches (src/lib/job-watched.ts). Only that hides the setup card. Never breaks the page.
 */
async function firstRun(): Promise<{ ref: string | null; hasJobs: boolean }> {
  try {
    const session = await getAuth().api.getSession({ headers: await headers() });
    if (!session) return { ref: null, hasJobs: false };
    const [arrival, jobs] = await Promise.all([
      arrivalFor(session.user.id),
      getDb()
        .select({ status: schema.checkinJobs.status, source: schema.checkinJobs.source, evidenceState: schema.checkinJobs.evidenceState })
        .from(schema.checkinJobs)
        .where(eq(schema.checkinJobs.userId, session.user.id)),
    ]);
    return { ref: arrival?.ref ?? null, hasJobs: jobs.some(jobIsWatched) };
  } catch {
    return { ref: null, hasJobs: false };
  }
}

async function Now() {
  const first = await firstRun();
  return <NowView firstRef={first.ref} hasJobs={first.hasJobs} installUrl={vercelIntegrationConfig() ? vercelInstallStartUrl("h7") : null} />;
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
