# Vercel monitoring MCP server

Spooky Particles has an MCP server at spookyparticles.com/api/mcp with tools such as whats_broken, open_items and did_my_push_land, so an agent can ask what is broken on your Vercel apps.

## What is a Vercel monitoring MCP server?

A Vercel monitoring MCP server gives a coding agent tools for checking deployments, projects and jobs. Vercel's own [MCP server](https://vercel.com/docs/agent-resources/vercel-mcp) answers on request about deployments and logs. Spooky Particles watches for open problems and tells your agent what is broken, including the build log line or scheduled job note when it has one.

The [monitor Vercel from an agent guide](/monitor-vercel-from-an-agent) explains how open problems reach a coding agent and how the agent can check whenever you ask.

## How do I connect it?

Set `SPOOKY_API_KEY` in the agent's environment, then add the server to Claude Code:

```bash
claude mcp add --transport http spooky https://spookyparticles.com/api/mcp --header "Authorization: Bearer $SPOOKY_API_KEY"
```

Never copy the key into the agent's configuration. The [Spooky MCP setup guide](/docs/mcp-server) has the connection details, and the guided [agent setup file](/setup.md) covers the wider setup. If MCP is unavailable, the [REST API guide](/docs/api) shows the API header pattern.

## What can my agent ask?

The server includes tools for the most common monitoring questions:

- `whats_broken` checks what is broken.
- `open_items` lists open work.
- `did_my_push_land` checks whether a push reached production and can also check for expected text on the production page.
- `commit_outcome` checks how a commit turned out.
- `project_status` inspects a project.
- `list_jobs` lists scheduled jobs.

A read key can look at account data. A write key can also change and remove Spooky records, including jobs, expirations, alert channels, findings and connections. A full control key adds key management, agent sign-in approval and account deletion. Every change is recorded in the audit log.

For a Claude Code-specific view of Claude Code and Vercel, see [Claude Code with Vercel](/claude-code-vercel).

## Does it change my code?

No. Spooky never changes your code itself. It reports what broke so the coding agent you already use can handle the work. The [agent fix workflow](/automate-fixes) explains that separate process.

To stop two agents taking the same bug, [claim the break before fixing it](/claim-a-break-before-fixing).

## Price

Free, requires your own coding agent.

[Return to Spooky Particles](/?ct=seo-spooky-vercel-monitoring-mcp)
