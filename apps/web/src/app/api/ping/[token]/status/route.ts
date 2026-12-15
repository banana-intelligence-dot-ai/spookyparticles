/**
 * GET https://spookyparticles.com/api/ping/<token>/status: read one job's state with its own
 * check-in link, so the job (or the agent that set it up) can confirm its pings land without an
 * account key. Read-only: it never records a check-in. It shows only that job, never the account.
 * Unknown tokens answer 200 with ok: false, like the ping itself. Never cached; the token is never logged.
 * Database down: 503 with Retry-After, like the ping.
 */
import { connection } from "next/server";
import { jobStatusByToken } from "@/lib/checkins";
import { pingUnavailable } from "@/lib/ping-unavailable";
import { unclaimedDisabled, unclaimedStatusByToken } from "@/lib/unclaimed-checkins";

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await ctx.params;
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  let job: Awaited<ReturnType<typeof jobStatusByToken>>;
  try {
    job = await jobStatusByToken(token);
    if (!job && !unclaimedDisabled()) {
      const unclaimed = await unclaimedStatusByToken(token);
      if (unclaimed) return new Response(JSON.stringify({ ok: true, ...unclaimed }), { status: 200, headers });
    }
  } catch (e) {
    return pingUnavailable(e, token, headers);
  }
  if (!job) return new Response(JSON.stringify({ ok: false, reason: "unknown" }), { status: 200, headers });
  return new Response(JSON.stringify({ ok: true, ...job, claimed: true }), { status: 200, headers });
}
