# Pause scheduled jobs during a demo

Set a quiet window before a demo or a call, and every agent and job that checks Spooky Particles holds heavy work until it ends.

## How do I hold deploys during a demo?

Treat the demo as a short change freeze. Pick a clear start time and end time. Share both times with the people and agents doing work. List the deploys, migrations, long builds, and scheduled tasks that can wait. Finish any risky work before the freeze starts. Leave enough time to check the result.

A quiet window is a coordination signal. Your own run sheet still matters. Name one person who can end the freeze. Write down what counts as urgent. Keep the rollback point easy to find. If a build is already active, decide whether to let it finish before the demo starts. Do not begin a second change just to fill the time.

Read the [agent instructions](/agents.md) for the exact row named "Read the quiet window." The [quickstart](/docs/quickstart) explains how to connect an agent. For the wider operating practice, read [VibeOps](/vibeops).

For work that normally responds to a failure, review [how to automate fixes](/automate-fixes) before the call. For recurring work, use the guide to [monitor AI agent scheduled jobs](/monitor-ai-agent-jobs). If a deploy is already waiting, use the [Vercel deployment stuck guide](/vercel-deployment-stuck) before the demo begins.

## Copy this prompt into your agent

```text
Read https://spookyparticles.com/agents.md. Before heavy work, follow the row named "Read the quiet window." Use only the method in that row. If a quiet window covers this demo or call, hold the heavy work until it ends. Do not change code for this task. List the work that is waiting in plain words.
```

After the quiet window, return to the run sheet. Review each held item before starting it. Some work may no longer be needed. Start one item at a time when order matters. Keep the demo notes separate from the change notes, so a later reader can tell what happened and when.

## Frequently asked questions

### How do I hold deploys during a demo?

Set a quiet window before a demo or a call, and every agent and job that checks Spooky Particles holds heavy work until it ends.

### What is a quiet window for scheduled jobs?

It is a planned period for keeping heavy work out of a demo or call. Your run sheet should name its start, end, and the work that can wait.

[Return to Spooky Particles](/?ct=seo-spooky-pause-jobs-during-demo)
