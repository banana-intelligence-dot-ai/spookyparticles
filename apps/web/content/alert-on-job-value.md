# Alert when a cron job's number crosses a limit

Send the job's number with each check-in. Choose a cap, daily threshold, or milestone so the number can trigger the alert you need.

## How do I alert when a cron job's number crosses a limit?

Add the number to the job's check-in ping. Then choose the limit type and how each new value should be handled.

A Spooky check-in ping can carry a number with `?value=123`. Per job, you can set a cap that warns at 80% and pages at 100%, a daily threshold that alerts once per UTC day, or a milestone that alerts at each multiple. Values can replace each other with total mode or add up through the day with count mode.

1. Add `?value=123` to the check-in ping.
2. Pick a cap, daily threshold, or milestone for the job.
3. Pick total when each new value should replace the last value. Pick count when values should add up through the UTC day.

Use the number produced by the job itself. Keep the unit consistent from one run to the next. A report count, queue size, score, or account balance should not switch meaning between pings.

For the full job setup, see [monitor AI agent jobs](/monitor-ai-agent-jobs) and the [quickstart](/docs/quickstart). To judge a JSON response instead, see [monitor a JSON endpoint](/monitor-json-endpoint). The wider operating guides cover [automating fixes](/automate-fixes) and [VibeOps](/vibeops).

## Copy this prompt into your agent

```text
Set up Spooky Particles by following https://spookyparticles.com/setup.md. Make this cron job ping its Spooky check-in with the number it produces by adding ?value= to the ping. Pick a cap, daily threshold, or milestone, then pick total or count.
```

## Frequently asked questions

### How do I alert when a cron job's number crosses a limit?

Add the number to the job's check-in ping. Then choose the limit type and how each new value should be handled.

### How can a cron job send its number?

Add `?value=123` to the check-in ping.

### How do total and count differ?

Total makes each new value replace the last value. Count adds values through the UTC day.

[Return to Spooky Particles](/?ct=seo-spooky-alert-on-job-value)
