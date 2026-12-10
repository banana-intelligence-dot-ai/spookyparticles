# Cronitor alternative for Vercel cron jobs

Spooky Particles hands the break to your own coding agent and checks that the fix went live, for Vercel cron jobs and GitHub Actions schedules. Free with your own agent. This page sets it beside Cronitor and Healthchecks.io, and says what each does well.

## What is different about Spooky?

Spooky tells your own coding agent, Claude Code or Codex, what broke. With the optional fix job on, your agent writes the fix in your repo under your rules, then asks Spooky to confirm it. Spooky checks the fix is live.

- **Vercel cron jobs.** Spooky reads your Vercel project's cron list and watches each run where it can read the request history, with no code change. It alerts when a run is missed or fails, and again when it recovers.
- **GitHub Actions schedules.** Add the free check-in Action at the end of the job. If no ping arrives within the grace period, Spooky alerts you and your coding agent. See [GitHub Actions schedule not running](/github-actions-schedule-not-running).

Spooky is for people who deploy on Vercel. The [quickstart](/docs/quickstart) connects your agent.

## What does Cronitor do well?

Cronitor watches jobs through [language SDKs and a telemetry API](https://cronitor.io/docs/cron-job-monitoring), and lists GitHub Actions among the platforms where it discovers jobs. Its plans include a status page, and it has its own [MCP server](https://cronitor.io/docs/mcp-server).

Price, as of 10 December 2026 ([Cronitor pricing](https://cronitor.io/pricing)): the free Hacker plan has 5 monitors, and the Business plan is $2 per monitor per month.

## What does Healthchecks.io do well?

Healthchecks is open source under the [BSD 3-clause license](https://github.com/healthchecks/healthchecks), and you can self-host it. It has run as a public service since [July 2015](https://healthchecks.io/about/). Its [GitHub Actions guide](https://healthchecks.io/docs/github_actions/) shows how to ping after a run, including from a separate workflow.

Price, as of 10 December 2026 ([Healthchecks.io pricing](https://healthchecks.io/pricing/)): the free Hobbyist plan monitors 20 jobs.

## What is each one good at?

- Healthchecks.io is good for open source code you can run yourself.
- Cronitor is good for a status page and SDKs in your own code.
- Spooky is good for Vercel cron jobs and GitHub Actions schedules, where Spooky hands the break to your coding agent and checks the fix went live.

## Frequently asked questions

### Is Spooky a Cronitor alternative?

Spooky is an alternative for Vercel cron jobs and GitHub Actions schedules. It tells your coding agent what broke and checks the fix went live.

### Is Spooky a Healthchecks.io alternative?

Spooky alerts when a check-in goes quiet past its grace period, like a ping monitor. It also tells your coding agent what broke and checks the fix went live, for Vercel cron jobs and GitHub Actions schedules.

### What does Spooky cost?

Free with your own agent.

[Return to Spooky Particles](/?ct=seo-spooky-cronitor-alternative)
