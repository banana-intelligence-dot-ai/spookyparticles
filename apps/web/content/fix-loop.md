# The fix loop: how to automate fixes when a Vercel deploy or scheduled job fails

Nothing you ship breaks quietly. That's the idea behind Spooky Particles. Here's the loop it runs when a Vercel deploy or a scheduled job fails, and why your own coding agent is the one that fixes it.

## Why a loop?

You build an app with a coding agent and ship it. It works. Then a deploy fails at 2 am, or a nightly job stops running, and nobody hears. A user tells you in the morning. You dig through logs and paste the error into your agent.

The agent could have fixed it hours ago. It just never heard. The loop closes that gap.

## The five steps

1. **Something breaks.** A production [deploy fails](/vercel-deployment-failed), a [build fails](/vercel-build-failed), a [cron job stops running](/vercel-cron-job-not-running), or a job on another host misses its [check-in](/docs/check-ins).
2. **Spooky notices.** It reads your Vercel and GitHub accounts and checks every 5 minutes. A Vercel read token covers your cron jobs with no code change.
3. **The alert carries the evidence.** For a failed deploy, that's the build log line that names the cause. For a missed job, it's the run that never happened.
4. **Your agent makes the fix.** The fix job, a GitHub workflow in your repo, hands Claude Code that evidence. It opens a pull request, or ships the fix where your repo's own rules allow it. Spooky never changes your code and never merges.
5. **The check turns green.** Spooky watches the next deploy or run and tells you when it recovers. A fix isn't done until it's live.

[Automate fixes](/automate-fixes) has the setup. For scheduled jobs, see [fix a failed cron job automatically](/fix-failed-cron-job-automatically).

## A real one

On Nov 9, 2026, this site's own production deploy failed on Vercel after 8 seconds. The build log named the cause:

```
Error [WorkflowBuildError]: Workflow bundle cannot run in the workflow sandbox.
```

Our agent got that line and pushed the fix. It was live 9 min 48 s after the failure. The [home page](/) replays it from the real log.

## What the loop won't do

The rules stay the same every time:

- Fix the cause. Never make a check pass by weakening it: no lower thresholds, no skipped tests, no deleted alerts.
- Read by default. Spooky never deletes anything in your accounts and never stores your environment variable values.
- Keep a record. Every change made through Spooky goes in an audit log.

Some breaks need a person, like a Vercel outage or an account setting. Spooky alerts you for those instead of handing them to your agent. [Expiry warnings](/docs/expiry-warnings) cover the slow ones: Vercel domain registrations and Node.js runtime deprecations, 30, 7 and 1 days ahead.

## Where to start

It's free and requires your own coding agent. Fixes run on your own plan. Give your agent [setup.md](/setup.md), or follow the [quickstart](/docs/quickstart).

For the bigger picture, read [VibeOps](/vibeops), the work of keeping shipped apps running, and [what to monitor on Vercel](/vercel-monitoring).

Nate Peace, Banana Intelligence, December 2026.
