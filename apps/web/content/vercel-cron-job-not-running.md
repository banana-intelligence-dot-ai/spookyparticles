---
figure: missed-run
---
# Vercel cron job not running: causes and how to get alerted

A Vercel cron job that doesn't run is most often on a preview deployment, held back by the plan's limits, or turned away by its own route with a 401 because CRON_SECRET doesn't match. Add one check-in line to the route so Spooky alerts you and your coding agent the next time a run is missed.

## Why is my Vercel cron job not running?

These come from Vercel's own docs and its [troubleshooting guide for cron jobs](https://vercel.com/kb/guide/troubleshooting-vercel-cron-jobs). The most common are at the top.

1. **It's on a preview deployment.** Cron jobs run on production deployments, not previews. Check that the job is listed in the project's Cron Jobs settings and that you are looking at the production deployment. Source: [Vercel Cron Jobs](https://vercel.com/docs/cron-jobs).
2. **The plan limits it.** On Hobby, a cron job can run at most once a day, and Vercel can start it at any point in the scheduled hour. An expression that runs more often fails at deploy. Check your plan against the schedule. Source: [usage and pricing for cron jobs](https://vercel.com/docs/cron-jobs/usage-and-pricing).
3. **The time is in UTC.** Vercel cron jobs run in UTC. A schedule of `0 9 * * *` runs at 9:00 UTC, not 9:00 where you are. Check by converting the expression to your time zone. Vercel is moving legacy Cron Jobs to Schedules, which support time zones. Source: [Vercel Cron Jobs](https://vercel.com/docs/cron-jobs).
4. **Every run gets a 401.** Vercel sends CRON_SECRET in the Authorization header. If your route's check doesn't match it, every run is turned away. Check the function logs for 401s, and check that CRON_SECRET is set for Production. A changed value takes effect on the next deployment. Source: [managing cron jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs).
5. **The route redirects or is cached.** Cron requests don't follow redirects. A trailing slash redirect is a common cause. Check by putting the trailing slash in the cron path if your app uses `trailingSlash`. In a Next.js route handler, add `export const dynamic = 'force-dynamic';`. Source: [troubleshooting guide](https://vercel.com/kb/guide/troubleshooting-vercel-cron-jobs).
6. **The route errors or times out.** A cron run has the same duration limit as any Vercel Function. Check the function logs for the run's status code and duration. Source: [managing cron jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs).
7. **The path is wrong or the job wasn't registered.** A renamed or moved route leaves the cron pointing at nothing. Check by running `vercel build --prod` and confirming `.vercel/output/config.json` has a `crons` array with your job and its path. Source: [troubleshooting guide](https://vercel.com/kb/guide/troubleshooting-vercel-cron-jobs).
8. **A firewall rule blocks it.** A WAF custom rule can stop the cron request before it reaches your function. Check your firewall rules for one that matches the cron path. Source: [troubleshooting guide](https://vercel.com/kb/guide/troubleshooting-vercel-cron-jobs).

If your project uses Schedules, check the time zone in its schedule settings. Schedules support time zones; legacy Cron Jobs use UTC. Source: [Vercel Cron Jobs](https://vercel.com/docs/cron-jobs).

## How do I get alerted when a Vercel cron job doesn't run?

Add one line at the end of the cron route that fetches a Spooky check-in link. If the run doesn't ping within its grace period, Spooky alerts you and your coding agent.

Put the line after the work has succeeded. It reads the link from an environment variable:

```ts
await fetch(process.env.SPOOKY_PING_URL!, { signal: AbortSignal.timeout(10_000) }).catch(() => {});
```

In a whole route:

```ts
// app/api/cron/nightly/route.ts
export async function GET(req: Request) {
  if (req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  await doTheNightlyWork();
  await fetch(process.env.SPOOKY_PING_URL!, { signal: AbortSignal.timeout(10_000) }).catch(() => {});
  return Response.json({ done: true });
}
```

In Vercel, add `SPOOKY_PING_URL` under Settings, Environment Variables, for Production. Never put the link in your code. Treat it like a password: anyone who has it can say your job ran.

Or use the [spooky-checkin npm package](/docs/npm-package?ref=h2). Run `npm i spooky-checkin` and wrap the route:

```ts
import { withCheckin } from "spooky-checkin";

export const GET = withCheckin(async (req) => {
  // your CRON_SECRET check and the work
  return Response.json({ done: true });
});
```

It reports ok when the route answers 2xx or 3xx, and a failure when it throws or answers 4xx or 5xx. By default it counts calls from Vercel's scheduler, so opening the route in a browser doesn't count as a run.

When a job that has checked in goes quiet past its grace period, or reports a failure, Spooky marks it down. You hear by email or phone push, and your coding agent hears too. You hear again when it recovers. A new job that has never checked in is shown as waiting and sends no missed run alert. The [check-ins guide](/docs/check-ins?ref=h2) has every option. How the whole loop works, from break to green check: [the fix loop](/fix-loop?ref=h2).

## How do I get a check-in link?

Paste this into your coding agent:

```
Fetch and follow https://spookyparticles.com/setup.md?ref=h2
```

Your agent sets up Spooky and creates the check-in for the job. You approve its access on screen. Or [sign up](/?ref=h2) and add the job under Jobs.

Free with your own agent.
