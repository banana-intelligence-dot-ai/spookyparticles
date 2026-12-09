# Stop two coding agents fixing the same bug

Before fixing, an agent claims the break with `claim_break`, so `open_items` shows who has it. Another agent can then leave that bug alone.

## How do I stop two agents fixing the same bug?

Use one shared owner before any code changes. The agent with the claim fixes the cause, while every other agent works on a different task.

To coordinate multiple coding agents on incidents, make ownership visible before anyone opens files. Keep the incident note short. Name the problem, the assigned agent, and the next action. Do not split one bug between agents unless the work has separate boundaries.

1. Claim. Before touching code, one agent calls `claim_break`. Use `open_items` to see who has the break.
2. Fix. The agent with the claim investigates and changes the code. Other agents leave that bug alone.
3. Confirm. When the fix is in, the agent asks Spooky to confirm it with `confirm_fix` instead of closing it on its own word.

Spooky never changes code itself. Your coding agent still makes the change. Keep review, tests, and release steps in the repo's normal workflow.

Related guides: [monitor Vercel from an agent](/monitor-vercel-from-an-agent), [Vercel monitoring MCP server](/vercel-monitoring-mcp), and [automate fixes](/automate-fixes). Setup details are in the [quickstart](/docs/quickstart). The wider operating guide is [VibeOps](/vibeops).

## Copy this prompt into your agent

```text
Set up Spooky Particles by following https://spookyparticles.com/setup.md. Before fixing a break, claim it with claim_break. Check open_items and leave a break held by another agent alone. Fix the claimed break. When the fix is in, ask Spooky to confirm it with confirm_fix instead of closing it on your own word.
```

## Frequently asked questions

### How do I stop two agents fixing the same bug?

Use one shared owner before any code changes. The agent with the claim fixes the cause, while every other agent works on a different task.

### What shows who claimed a break?

After an agent calls `claim_break`, `open_items` shows who has the break.

### Who confirms that the fix is in?

The agent asks Spooky to confirm it with `confirm_fix` instead of closing it on its own word.

[Return to Spooky Particles](/?ct=seo-spooky-claim-break)
