# Spooky Particles

Cron and scheduled-job monitoring (heartbeat check-ins) plus deploy monitoring for apps on Vercel. You ship the app; Spooky keeps it running.

Live at [spookyparticles.com](https://spookyparticles.com). Sign in with Vercel.

## What it does

- **Watches schedules and deploys.** Every Vercel cron job and schedule, with an alert when a run misses or fails and again when it recovers. A failed deploy comes with the log line that names the cause.
- **Checks the basics.** Uptime, server-error spikes, secrets in browser-readable variables, open preview links, unguarded cron routes, dependency updates, dates that expire. The full list is [the Standard](docs/standard/STANDARD.md).
- **Lists what you run.** Every outside service each project depends on, what it costs on your Vercel bill, and whether it is still used.
- **Hands work to your agent.** An MCP server and a REST API, so a coding agent can ask what is broken, then write the fix in its own pull request. Spooky never changes your code itself. Setup for agents: [spookyparticles.com/setup.md](https://spookyparticles.com/setup.md).

## Skills

One agent skill per item of [the Standard](docs/standard/STANDARD.md). Any coding agent that reads `SKILL.md` files (Claude Code, Codex, Cursor and others) can run one to bring a Vercel project up to that item. Each skill says how to check the item, how to fix it, and how to prove it is done. Every skill ends in a pull request or in steps for a person. None of them touches a secret's value or deletes anything. They work without Spooky; with Spooky, each names the API field or MCP tool that shows the item.

Install all of them for your agents:

```bash
npx skills add banana-intelligence-dot-ai/spookyparticles
```

Or copy one folder from `skills/` into your agent's skills folder, for example `.claude/skills/` for Claude Code.

### Claude Code plugin

The plugin bundles every skill here plus the Spooky MCP server:

```bash
claude plugin marketplace add banana-intelligence-dot-ai/spookyparticles
claude plugin install spooky-particles@banana-intelligence
```

Or, on Claude Code 2.1.275 or later, in one step:

```
/plugin install spooky-particles --marketplace banana-intelligence-dot-ai/spookyparticles
```

The MCP server reads your key from the `SPOOKY_API_KEY` environment variable. Make a key at [spookyparticles.com/app/agents](https://spookyparticles.com/app/agents) and export it in your shell yourself. Never paste it into chat. Privacy: [spookyparticles.com/privacy](https://spookyparticles.com/privacy).

| # | Standard item | Skill | Spooky shows it in |
|---|---|---|---|
| 1 | Someone hears within 10 minutes when the live site stops answering | [spooky-uptime](skills/spooky-uptime/SKILL.md) | `uptime.state` in `GET /api/v1/projects` |
| 2 | Someone hears when a production deploy fails | [spooky-deploy-alerts](skills/spooky-deploy-alerts/SKILL.md) | `whats_broken`, `GET /api/v1/incidents` |
| 3 | Someone hears when server errors spike | [spooky-error-alerts](skills/spooky-error-alerts/SKILL.md) | reason `needs_read_token` in `list_findings` |
| 4 | Every scheduled job is watched | [spooky-checkin](skills/spooky-checkin/SKILL.md) | `list_jobs`, `GET /api/v1/checkins` |
| 5 | No secret sits in a variable the browser can read | [spooky-public-secret](skills/spooky-public-secret/SKILL.md) | check `secret_in_public_code` in `list_findings` |
| 6 | Preview links are not open to the world | [spooky-previews](skills/spooky-previews/SKILL.md) | check `previews_open` in `list_findings` |
| 7 | Scheduled routes refuse callers without the cron secret | [spooky-cron-guard](skills/spooky-cron-guard/SKILL.md) | check `cron_unguarded` in `list_findings` |
| 8 | Secrets are marked sensitive | [spooky-sensitive](skills/spooky-sensitive/SKILL.md) | check `secret_not_sensitive` in `list_findings` |
| 9 | Dependencies get update pull requests on their own | [spooky-deps](skills/spooky-deps/SKILL.md) | check `deps_not_updated` in `list_findings` |
| 10 | Nothing breaks on a date by surprise | [spooky-expiry](skills/spooky-expiry/SKILL.md) | `list_expirations`, `GET /api/v1/expirations` |
| 11 | Every outside service is listed, with cost and use | [spooky-service](skills/spooky-service/SKILL.md) | `services[].usage`, `monthlyCostUsd` in `GET /api/v1/services` |
| 12 | A spend limit is set | [spooky-spend-limit](skills/spooky-spend-limit/SKILL.md) | not checked yet; `bill` in `GET /api/v1/services` helps pick the amount |

The `spooky` skill ([skills/spooky](skills/spooky/SKILL.md), also served at [spookyparticles.com/skill.md](https://spookyparticles.com/skill.md)) works through Spooky's findings one at a time and points to the skill for each item.

## Scan scheduled jobs

Run this in a repository to list its Vercel crons and GitHub Actions schedules:

```bash
npx github:banana-intelligence-dot-ai/spookyparticles#v0.1.0 scan
```

npx downloads release v0.1.0 from GitHub. The scan then reads `vercel.json` and `.github/workflows` in the current folder, prints a table, reads local files only and needs no key.

## Save a check-in link to Vercel

```bash
export SPOOKY_API_KEY=...   # a write key from spookyparticles.com/app/agents
npx github:banana-intelligence-dot-ai/spookyparticles checkin --name "nightly sync" --every 1440 --vercel-env NIGHTLY_PING_URL
```

`spooky checkin` makes the check-in and saves its link as a production env var with your local `vercel env add`. The link is never printed. Run `vercel login` and `vercel link` in the project folder before this. A rerun with the same name reuses the check-in; to save the link again, remove the env var with `vercel env rm <NAME> production` before the rerun.

## Wrap any command

`spooky run` runs a command, then pings its check-in link. Ok when the command exits 0, every `--expect` text appeared in combined stdout and stderr, and no `--fail-on` text appeared. Fail otherwise. A missing expectation after exit 0 makes the wrapper exit 1. Otherwise it exits with the command's exit code.

```bash
# crontab: nightly at 03:00
SPOOKY_PING_URL=<your check-in link>
0 3 * * * npx github:banana-intelligence-dot-ai/spookyparticles run --expect "Backup complete" --fail-on "Not signed in" -- /usr/local/bin/backup.sh
```

- The command runs with no shell, and its output streams to your terminal as usual.
- `--expect "<text>"` and `--fail-on "<text>"` can be repeated. Every expected text must appear in the combined output.
- The link comes from the `SPOOKY_PING_URL` environment variable, so it stays out of process lists. `--ping <url>` also works.
- By default Spooky sends the exit code without output. With `--send-output`, a failed run also sends a trimmed tail of redacted output. Redaction covers obvious secrets (tokens, keys, passwords, Bearer and Basic values, passwords in URLs), but it is a backup, not a guarantee. Use `--send-output` on jobs whose logs hold no secrets.
- The link is never printed. If Spooky can't be reached, a warning is printed and the wrapper result is unchanged.
- This ships with the next release tag. Until then, the `#v0.1.0` pin does not include `run`.

## MCP server

Remote, streamable HTTP at `https://spookyparticles.com/api/mcp`, with `Authorization: Bearer <your key>`. Make a key at [spookyparticles.com/app/agents](https://spookyparticles.com/app/agents). A read key runs the read tools; a write key adds the write tools. Nothing deletes. Listed in the official MCP Registry as `io.github.banana-intelligence-dot-ai/spookyparticles`.

```bash
claude mcp add --transport http spooky https://spookyparticles.com/api/mcp --header "Authorization: Bearer $SPOOKY_API_KEY"
```

Full tool list and setup for agents: [spookyparticles.com/setup.md](https://spookyparticles.com/setup.md).

## How it is built

Next.js (App Router) on Vercel, Neon Postgres through Drizzle, Better Auth, Vercel Workflow for long syncs. Every capability is an `/api/v1` endpoint first; the web app, the MCP server and agents all use the same API.

- `apps/web`: the app, the API and the MCP server. Run it locally with [apps/web/README.md](apps/web/README.md).
- `packages/tier0`: rules that sort billing and renewal email by sender, with no model call.
- `docs/standard`: what "done" means for a project on Vercel.
- `skills`: one agent skill per Standard item.

## Security rules, enforced in code

- Reads by default. Calls to your providers are reads, except one: starting the fix workflow on GitHub in repos where you added it. Nothing on your accounts is deleted.
- Environment variable values are never stored. When Vercel returns one, it is dropped in memory.
- Every action is written to an append-only audit log.
- Revoking a connection deletes its tokens at once and, within 30 days, the data only that connection supplied.

Found a security problem? Email hello@spookyparticles.com rather than opening an issue.

## License

MIT. See [LICENSE](LICENSE).
