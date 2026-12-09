# Know when your webhook handler stops working

To know when your webhook handler stops working, have it ping a Spooky check-in each time it processes an event. Use count mode with a daily threshold, so a quiet handler raises an alert.

## How do I monitor webhook failures?

Spooky does not receive or replay webhooks. Have the handler ping a Spooky check-in each time it processes an event, in count mode with a daily threshold, so a quiet handler raises an alert. If the handler starts answering with server errors, Spooky sees the rise only where it can read the project's request history on Vercel.

Put the ping after the handler has processed the event successfully. The ping is one GET and needs no API key. Send `?count=N` with the successful ping and set `minCount` when creating or updating the check-in. Spooky flags a count below the minimum. A missing count does not fail the run.

Treat the ping link like a password. Anyone with it can report a check-in. Follow the [quickstart](/docs/quickstart) to set up a key. The guide to [monitoring AI agent jobs](/monitor-ai-agent-jobs) shows how the returned ping line is placed after a successful run.

For a handler you already watch in your provider's dashboard, that may be enough. A check-in helps when nobody is looking.

## Copy this prompt into your agent

```text
Follow https://spookyparticles.com/setup.md. Create a Spooky check-in for this webhook handler in count mode with minCount. Add a ?count=N ping after events are processed successfully. Never print the key or ping link.
```

## What if the handler returns server errors?

Check the provider's logs for the cause. For a handler on Vercel, use the [Vercel 500 internal server error guide](/vercel-500-internal-server-error). Read [automate fixes](/automate-fixes) for the wider coding agent flow. [VibeOps](/vibeops) explains the broader practice of keeping shipped apps running.

## How do I know when a webhook handler stops working?

Ping a Spooky check-in after each event is processed. Use count mode with a daily threshold, so a quiet handler raises an alert.

## Does Spooky receive or replay webhooks?

No. Spooky does not receive or replay webhooks. The handler calls its check-in link after it processes an event.

[Return to Spooky Particles](/?ct=seo-spooky-monitor-webhook-handler)
