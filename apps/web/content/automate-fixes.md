# How to automate fixes for failed Vercel deploys and scheduled jobs with your own coding agent

To automate fixes, connect Vercel and GitHub to Spooky Particles and add one GitHub workflow per repo. When a deploy fails or a scheduled job misses, Spooky starts it, and your coding agent writes the fix as a pull request.

The agent gets what failed, with the cause when Spooky can find it. It ships directly only where your repo's own rules allow. This is one part of [VibeOps](/vibeops), the work of keeping shipped apps running.

To let an agent set up Spooky, see [how an agent runs setup from a setup.md file](/setup-md).

Before routing a failure, see [how to check if a Vercel deployment is live](/check-vercel-deploy-is-live).

To judge the result of scheduled work, [monitor a JSON endpoint value](/monitor-json-endpoint).

For a missed or failed run, see how to [automatically fix a failed cron job](/fix-failed-cron-job-automatically).

For a failed build, see how to [automatically fix a failed Vercel deploy](/fix-failed-vercel-deploy-automatically).

To start with alerts, see [Vercel monitoring for coding agents](/monitor-vercel-from-an-agent).

For jobs run by the agent itself, see how to [monitor AI agent scheduled jobs](/monitor-ai-agent-jobs).

Before a demo or call, [pause scheduled jobs with a quiet window](/pause-jobs-during-demo).

To stop two agents taking the same bug, [claim the break before fixing it](/claim-a-break-before-fixing).

To watch a number from each run, [alert when the job's value crosses a limit](/alert-on-job-value).

For webhook handlers, see how to [know when your webhook handler stops working](/monitor-webhook-handler).

For the plain review flow, see [bug fixing for Vercel apps](/automatic-bug-fixing-vercel).

If a deployment stays queued or initializing, use the [Vercel deployment stuck fixes](/vercel-deployment-stuck).

To choose where Vercel sends failure alerts, set up [Vercel deployment notifications](/vercel-deployment-notifications).

For what Vercel's own alerts cover, see [Vercel Alerts](/vercel-alerts).

If the build reaches Vercel's time or memory limit, use the [Vercel build timeout and out of memory fixes](/vercel-build-timeout-and-out-of-memory).

See [where Vercel stores logs](/vercel-error-log) before routing a failure to your agent.

## How do I set it up?

1. Give your coding agent [setup.md](/setup.md). Claude Code and Codex can both read it. The [quickstart](/docs/quickstart) has the same steps.
2. Approve the agent's sign-in code, then connect GitHub and Vercel on one page. Spooky reads both accounts. In your repos it can also start the fix workflow.
3. Run `claude setup-token` once in your own terminal and save what it prints. Your agent stores it as a repository secret without seeing it.
4. Your agent adds `.github/workflows/spooky-fix.yml` to each repo by pull request. Merge it.
5. For jobs that run outside Vercel, your agent adds a [check-in](/docs/check-ins), so a missed run counts as a failure too.

## What does your agent receive?

- The project, the check that failed and a link to it.
- The cause when Spooky can find it: the build log line for a deploy (see [how to read a failed Vercel deployment](/vercel-deployment-failed) by hand, [a failed Vercel build](/vercel-build-failed), [a failed deploy that started from GitHub](/vercel-deployment-failed-github), [the Root Directory error](/vercel-root-directory-does-not-exist), or [a missing environment variable](/vercel-env-var-not-found-build)), or the missed or failed run for a scheduled job.
- One rule, every time: fix the cause, never make a check pass by weakening it. No lower thresholds, no skipped or deleted checks, tests or alerts. See [alarm checks](/docs/alarms).

If a scheduled job is still failing 15 minutes later, Spooky alerts your people on ntfy or email. For a site that stops answering, see [Vercel uptime monitoring](/vercel-uptime-monitoring).

## What does Spooky never do?

- Spooky never merges a pull request and never deletes anything in your accounts. Its one action in your repos is starting workflows: the fix workflow, and a backup workflow if you set one up.
- It never changes DNS, billing or provider settings.
- It never stores the values of your environment variables.
- Every change made through Spooky is kept in an audit log.

## Price

Free, requires your own coding agent. Fixes run on your own plan.

## Vercel Agent

Vercel Agent, in public beta, reviews code and investigates production issues inside Vercel. Spooky Particles sends the work to the coding agent you already use, on your own plan, and also covers scheduled jobs that run on other hosts. You can use both.

## Questions

**Which coding agents work?** Claude Code runs the GitHub workflow. Codex can use the same API and MCP server from your editor.

**Does it ship the fix itself?** Spooky never does. Your agent opens a pull request, or ships directly only where your repo's CLAUDE.md or AGENTS.md allows it.

**What counts as a failure?** A failed production deploy, a page that stops answering, or a scheduled job that misses or reports an error.

**Do I need to change my code?** With a Vercel read token, Vercel cron jobs are watched with no code change. With the Vercel integration alone, and for jobs on other hosts, add a one-line check-in.

To have Claude Code look at your Vercel projects when you ask, see [Claude Code with Vercel](/claude-code-vercel).
Using Codex? See [how to deploy to Vercel with Codex](/codex-vercel-deploy).

To inspect failures before a fix, use the [Vercel monitoring MCP server](/vercel-monitoring-mcp).

How the whole loop works, from break to green check: [the fix loop](/fix-loop).
