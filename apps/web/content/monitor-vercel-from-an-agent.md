# Monitor Vercel from an AI agent

Connect Spooky Particles and turn on agent alerts. Open problems reach Claude Code or Codex at session start with the build log line or job note. Any agent can also ask `whats_broken` or call `/api/v1/incidents`.

## How do I monitor Vercel from an AI agent?

Connect Spooky Particles, turn on agent alerts, and give your coding agent the Spooky MCP server or REST endpoint. It will hear about open problems at session start, or it can check whenever you ask.

## How does my coding agent know a Vercel deploy failed?

Vercel's [MCP server](https://vercel.com/docs/agent-resources/vercel-mcp) and [CLI](https://vercel.com/docs/cli) answer when you ask. Spooky starts the other way round: it watches for open problems, then brings the build log line or scheduled job note into the next Claude Code or Codex session.

Claude Code also checks before later prompts and speaks only when the list changed. Any other agent can ask through the `whats_broken` MCP tool or `GET /api/v1/incidents`.

1. Follow the [guided agent setup file](/setup.md), or use the [agent monitoring quickstart](/docs/quickstart).
2. Connect Spooky Particles and turn on agent alerts.
3. Add the server with the [Spooky MCP setup guide](/docs/mcp-server), or use the API header pattern below.

The [Claude Code Vercel guide](/claude-code-vercel) explains the same handoff for Claude Code specifically.

## Copy this prompt into your agent

```text
Check whether a Vercel deploy or scheduled job is broken. First call Spooky's whats_broken MCP tool. If MCP is unavailable, read SPOOKY_API_KEY from the environment and GET https://spookyparticles.com/api/v1/incidents with an Authorization: Bearer header using the stdin header pattern at https://spookyparticles.com/docs/api. Never print the key or put it on a command line. Report the build log line or job note. Do not change code until I ask.
```

The [REST API header pattern](/docs/api) passes the header to `curl` through standard input, keeping the key out of shell history and the process list.

## How can I check without Spooky Particles?

Use Vercel's own tools for checks that begin when you ask:

1. Add Vercel's MCP server using the command in Vercel's [MCP server documentation](https://vercel.com/docs/agent-resources/vercel-mcp), then ask your agent about a deployment or its logs.
2. Or install the [Vercel CLI](https://vercel.com/docs/cli) and ask your agent to run the relevant command. Vercel documents [`vercel logs`](https://vercel.com/docs/cli/logs) for reading runtime logs.

Those options are useful for an on-demand check. Spooky adds the proactive session alert, and it never changes your code itself. For related reading, see the [agent fix workflow](/automate-fixes) and the [VibeOps operating practice](/vibeops).

To stop two agents taking the same bug, [claim the break before fixing it](/claim-a-break-before-fixing).

## Price

Free, requires your own coding agent.

[Return to Spooky Particles](/?ct=seo-spooky-monitor-vercel-from-an-agent)
