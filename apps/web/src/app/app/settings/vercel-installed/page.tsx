import { and, eq, like, notInArray } from "drizzle-orm";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { CopyButton } from "@/components/copy-button";
import { getDb, schema } from "@/db";
import { getAuth } from "@/lib/auth";
import { pingUrlFor } from "@/lib/checkins";
import { INSTALL_REF_PREFIX, MAX_INSTALL_CRONS, installCronSnippet, parseInstallCronRef } from "@/lib/vercel-install-checkins";
import { retryInstall } from "./retry-install";

export const metadata = { title: "Vercel crons watched" };

type Params = Promise<{ connection?: string; incomplete?: string; capped?: string }>;

// Session and query reads are request data; under cacheComponents they must sit inside Suspense or the build fails.
export default function VercelInstalledPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<p className="text-[14px] text-fg-3">Loading…</p>}>
      <VercelInstalled searchParams={searchParams} />
    </Suspense>
  );
}

async function VercelInstalled({ searchParams }: { searchParams: Params }) {
  // Read the request first: getAuth() opens the database, which the build must never reach.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) redirect("/");
  const { connection, incomplete, capped } = await searchParams;
  if (!connection || !/^[0-9a-f-]{36}$/i.test(connection)) redirect("/app/settings");
  const [installed] = await getDb().select({ id: schema.connections.id, externalAccountId: schema.connections.externalAccountId })
    .from(schema.connections).where(and(eq(schema.connections.id, connection), eq(schema.connections.userId, session.user.id), eq(schema.connections.provider, "vercel"), eq(schema.connections.status, "active"))).limit(1);
  if (!installed || !installed.externalAccountId.startsWith("integration:")) redirect("/app/settings");
  const rows = await getDb().select({ name: schema.checkinJobs.name, token: schema.checkinJobs.token, externalRef: schema.checkinJobs.externalRef })
    .from(schema.checkinJobs).where(and(eq(schema.checkinJobs.userId, session.user.id), eq(schema.checkinJobs.vercelConnectionId, connection), eq(schema.checkinJobs.source, "manual"), notInArray(schema.checkinJobs.status, ["paused", "retired"]), like(schema.checkinJobs.externalRef, `${INSTALL_REF_PREFIX}%`)));
  const jobs = rows.flatMap((job) => {
    const cron = parseInstallCronRef(job.externalRef);
    return cron ? [{ ...job, ...installCronSnippet(cron.projectId, cron.path) }] : [];
  });
  return <div className="max-w-3xl">
    <h1 className="text-t5 font-medium text-fg">{jobs.length} crons now watched</h1>
    {incomplete === "1" && <div className="mt-3 text-t3 text-fg-2">Some projects could not be read. <form action={retryInstall} className="inline"><input type="hidden" name="connection" value={connection} /><button type="submit" className="underline">Retry project read</button></form></div>}
    {capped === "1" && <p className="mt-3 text-t3 text-fg-2">This read reached the {MAX_INSTALL_CRONS} cron safety bound. Additional crons are not watched yet.</p>}
    <p className="mt-3 text-t3 text-fg-2">For each cron, copy its private check-in URL into the named environment variable on Vercel. Keep the variable private. Then add the line at the end of the route, after a successful run.</p>
    <ul className="mt-8 space-y-6">{jobs.map((job) => (
      <li key={job.externalRef} className="rounded-lg border border-line-2 bg-raised p-4">
        <h2 className="text-t3 font-medium text-fg">{job.name}</h2>
        <div className="mt-3 flex items-center gap-2 text-t2 text-fg-2"><code>{job.envName}</code><CopyButton value={pingUrlFor(job.token)} label={`Copy private check-in URL for ${job.name}`} hideValueInLabel /></div>
        <code className="mt-3 block overflow-x-auto rounded-md bg-field p-3 font-mono text-t2 text-code">{job.snippet}</code>
      </li>
    ))}</ul>
    <Link href="/app/jobs" className="mt-8 inline-block text-t2 text-fg underline">See schedules</Link>
  </div>;
}
