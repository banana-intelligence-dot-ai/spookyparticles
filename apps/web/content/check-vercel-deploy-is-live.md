# Check if a Vercel deployment is live and verify the deploy from the CLI

To check if a Vercel deployment is live, confirm the deployment is Ready, open the production URL, and look for your change. Spooky can check the commit and expected text together through REST or MCP.

## How do I check a Vercel deployment by hand?

1. Open your project in the Vercel dashboard and select Deployments.
2. Find the deployment for your commit and check that its status is Ready.
3. Open the live production URL and look for the exact change you expected.
4. From the CLI, run `vercel ls` to list recent deployments, then run `vercel inspect <url>` for the deployment you want to check. See [Vercel's CLI reference](https://vercel.com/docs/cli/list) for the list command and its status values.

The deployment status and the page check answer different questions. Ready says the deployment completed. Opening the production URL and finding your change confirms what the live page shows.

## How can an agent tell whether my Vercel push went live?

Spooky's `GET /api/v1/push-check` and MCP tool `did_my_push_land` take the repo, commit SHA and text you expect. You can also give a page path, which defaults to `/`. Spooky checks whether the commit is live in production and whether the production page answers 200 and shows the text. `live` is true only when both checks pass.

The [MCP server guide](/docs/mcp-server) shows how to connect the tool. See [Claude Code with Vercel](/claude-code-vercel) for the wider CLI and MCP choices, or [automate fixes](/automate-fixes) when a failed deployment should go to your coding agent.

For the steps before this check, see how to [automatically fix a failed Vercel deploy](/fix-failed-vercel-deploy-automatically).

## Copy this prompt into your agent

```text
Check whether my Vercel push went live. Use Spooky's did_my_push_land tool with repo "owner/repo", commit SHA "abcdef1" and expected text "the text I changed". If the text is on a path other than /, use that path. Tell me the commit state and whether the live page shows the text.
```

## Did my Vercel deploy go live if its status is Ready?

Ready tells you the deployment completed, but check the production URL too. Look for the exact text or change from your commit to confirm that the page people visit shows it.

## When is checking by hand enough?

For one deployment, the dashboard, live URL and CLI are often enough. Use Spooky's push check when you want your agent to check the commit and live page together or repeat the same check after another push.

[Return to Spooky Particles](/?ct=seo-check-vercel-deploy-is-live)
