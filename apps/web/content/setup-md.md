# What is a setup.md file for AI agents?

A setup.md is a plain Markdown file an AI agent fetches and follows to set a tool up for its person. Spooky's lives at https://spookyparticles.com/setup.md; the person approves a sign-in code and clicks connection links, so the agent never holds an OAuth token.

## What is a setup.md file?

A setup.md gives an agent setup instructions as plain text. It can mix commands the agent runs with links and approvals for its person.

## How does Spooky's setup.md work?

Spooky's `/setup.md` route serves the current Markdown instructions. The file uses numbered steps for the agent to follow in order.

1. The agent fetches `https://spookyparticles.com/setup.md`.
2. The agent checks the address.
3. The agent gets the public setup scripts.
4. The agent starts the setup script.
5. The person approves the sign-in code through its link.
6. The person connects GitHub and Vercel through their links.
7. The script saves the new read key in the Keychain on a Mac, or in a protected file elsewhere.
8. The agent follows the remaining setup steps.
9. The agent verifies the setup.

After setup, the agent can use the [MCP server](/docs/mcp-server), work with [Claude Code and Vercel](/claude-code-vercel), or follow the [agent quickstart](/docs/quickstart). To see what happens when something breaks, read [automate fixes](/automate-fixes).

The agent never receives a GitHub or Vercel OAuth token. The read key never passes through chat.

## Copy this prompt into your agent

```text
Set up Spooky Particles for me. Fetch https://spookyparticles.com/setup.md and follow it. Never paste a key into chat.
```

## A fair note on other tools

Other products publish their own setup.md, for example [Mintlify](https://www.mintlify.com/blog/setup-md); the idea is a convention, not a formal standard.

[Return to Spooky Particles](/?ct=seo-spooky-setup-md)
