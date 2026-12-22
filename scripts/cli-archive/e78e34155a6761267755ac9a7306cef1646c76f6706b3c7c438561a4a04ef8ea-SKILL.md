---
name: spooky
description: Check on and set up Spooky Particles for a person's Vercel projects. Use when asked how Spooky or their projects are doing, what is broken, to set up or reconnect Spooky, or to work through Spooky's findings one pull request at a time.
---

# Spooky Particles

Spooky Particles watches a person's Vercel projects: deploys, scheduled jobs, uptime, and a short check of five things per project. It tells you what is wrong. You fix one thing as a pull request. A person merges it. Spooky checks again by itself.

It also lists outside services found from Vercel environment variable names. `GET /api/v1/services` shows which projects use each service, any recorded monthly cost, and where two or more projects share one. With a write key, `POST /api/v1/services` after signing a project up for a service. Send `project`, `service`, and optionally `monthlyCostUsd` and a short `note`. This records a fact in Spooky Particles; it does not change the provider.

The Check page also lists known Vercel Node.js runtime deprecations and Vercel domain registration expiries, soonest first. `GET /api/v1/expirations` returns the same dates plus domains whose registration date is unknown. Alerts arrive at 30, 7 and 1 days before a known date; auto-renewing domains alert only at 7 and 1 days. Dates for domains registered elsewhere are unknown.

You never hold the person's Vercel or GitHub access. Your only credential is an agent key.

## How to call the API

The base URL is `https://spookyparticles.com`. Before each REST call, run the following in the same shell command. It checks the environment, then the macOS Keychain, then the saved file. It keeps the key in a shell variable only, sends the header to curl on standard input, and stops if no key is available. Do not print or export the key.

```sh
(
unset key key_file carriage_return curl_status
key=${SPOOKY_API_KEY:-}
if [ -z "$key" ] && command -v security >/dev/null 2>&1; then
  key=$(security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null) || key=
fi
key_file="${XDG_CONFIG_HOME:-$HOME/.config}/spooky/agent-key"
if [ -z "$key" ] && [ -r "$key_file" ]; then
  IFS= read -r key < "$key_file" || [ -n "$key" ] || key=
fi
carriage_return=$(printf '\r')
key=${key%"$carriage_return"}
[ -n "$key" ] || { printf 'No Spooky agent key found. Run spooky.sh start first.\n' >&2; exit 1; }
printf 'Authorization: Bearer %s\n' "$key" | curl -fsS -H @- https://spookyparticles.com/api/v1/open
curl_status=$?
unset key
exit "$curl_status"
)
```

For a POST, use the same block, then replace the request and status lines with these lines:

```sh
printf 'Authorization: Bearer %s\n' "$key" | curl -fsS -X POST -H @- -H 'content-type: application/json' -d '{"project":"owner/project","service":"example"}' https://spookyparticles.com/api/v1/services
curl_status=$?
unset key
exit "$curl_status"
```

Use this pattern for every REST call below, changing the method, path, and JSON body as stated. Never put the key on a command line.

## Check status

When your person asks how Spooky or their projects are doing:

1. Run `sh ~/.config/spooky/spooky.sh status`. It says whether GitHub and Vercel are connected and gives the next step. If the script is missing or says "Not signed in", go to **Finish setup**.
2. Call the MCP tool `breaks` with `{"action":"current"}`, or run `sh ~/.config/spooky/spooky.sh problems`. This is what is failing right now.
3. Call `GET /api/v1/open`. It lists what is open, who has it and the next step.
4. Tell your person in five lines or fewer: what is connected, what is failing now, and what is waiting on them. Lead with anything failing.

## Finish setup

If your person only wants scheduled jobs watched and there is no key yet, you need no account. Follow **Start** at the top of https://spookyparticles.com/setup.md: make an unclaimed check-in, ping it once, and give your person the claim link. Offer the full setup below only if they want more.

1. Check that `SPOOKY_API_KEY` is set in your environment, or that this computer is already signed in (`sh ~/.config/spooky/spooky.sh status` answers). Never print the key. Never ask for it in chat.
2. If neither, follow https://spookyparticles.com/setup.md. Its `sh ~/.config/spooky/spooky.sh start` shows the person a sign-in code; they approve it in their browser and a **read** key is saved on this computer, never in chat. A read key can look. Taking findings or recording service sign-ups needs a **write** key: run `sh ~/.config/spooky/spooky.sh start --write`, and the person approves write access on screen. If `SPOOKY_API_KEY` was already set, unset it when the script says so to use the new saved key. Device sign-in can never grant full control. A full control key can manage keys, approve another agent's sign-in and schedule account deletion.
3. Connect the tools. In Claude Code:

```bash
claude mcp add --transport http spooky https://spookyparticles.com/api/mcp --header "Authorization: Bearer $SPOOKY_API_KEY"
```

Other agents: an HTTP MCP server at `https://spookyparticles.com/api/mcp` with the header `Authorization: Bearer $SPOOKY_API_KEY`.

Read tools look at account data. The REST routes named in this skill handle the operations described here. Prefer `PATCH /api/v1/checkins/<job id>` with `{"retired":true}` when you may need the job again. Only schedule account deletion when your person asked in plain words. Every change is audited.

## One finding per run

1. Call the MCP tool `breaks` with `{"action":"current"}`. If a deploy or a scheduled job is failing now, tell your person first. That is more urgent than a finding. If you fix it, deploy, then call `fixes` with `{"action":"confirm","project":"owner/project"}`. Say it is fixed only when it answers `fixed`; on `checking`, wait `retryAfterSeconds` and ask again.
2. Call `POST /api/v1/checks/next`. It returns one finding, most serious first, or none.
3. Read `handoff` on the finding:
   - `pull_request`: follow `instructions`. Work on a new branch in the `repo` it names. Make the smallest change that fixes this one finding. Open a pull request.
   - `person`: only a person can change this. Give them `fix.text` and the `fix.settingUrl` link, word for word.
4. If the finding has `personAfter`, tell your person that step too. Put it in the pull request description.
5. Call `POST /api/v1/checks/<finding id>/report` with one outcome in the JSON body:
   - `pr_opened`, with `prUrl`.
   - `told_person`, when you passed the steps to your person.
   - `could_not_fix`, with a short `note` that says why.
   - `not_a_problem`, with a short `note` that says why. The person decides.
6. Stop. Tell your person what you did and what is waiting on them.

A report never marks a finding fixed. Spooky marks it fixed only when its own next check passes.

Each finding belongs to one item of the Spooky Standard, and each item has its own skill with fuller check, fix and proof steps: https://github.com/banana-intelligence-dot-ai/spookyparticles/tree/main/skills. For example, `cron_unguarded` is `spooky-cron-guard`, `secret_in_public_code` is `spooky-public-secret`, `previews_open` is `spooky-previews`, `secret_not_sensitive` is `spooky-sensitive`, and `deps_not_updated` is `spooky-deps`.

## Clearing notices

`GET /api/v1/open` lists what is open now, who has it and the next step. When your person says a notice does not matter, call `POST /api/v1/notices/clear` with `{"keys":<clearKeys>}`; `DELETE /api/v1/notices/clear` with the same body restores it. When a project has ended, or one kind of notice on it is expected, call `POST /api/v1/mutes` with `project` and `kind`; `DELETE /api/v1/mutes` with the same body undoes it. These changes need a write key and are logged. Clear or mute only when your person asks.

## Rules

- Pull requests only. Never merge. Never push to the default branch. Never turn on auto-merge.
- One finding per run. If `POST /api/v1/checks/next` returns the same finding again, you have not reported on it yet.
- Each finding gets three tries. After that it waits for a person.
- Never print or guess a host secret value. Agent keys made through `POST /api/v1/api-keys` are returned once and must be handled as credentials. If a fix needs a new host secret, the person creates it.
- Never change Vercel settings, DNS, billing or anything outside the repo.
- After a service sign-up, use `POST /api/v1/services` with the Vercel project name. Never include a key or secret value in the note.
- If `POST /api/v1/checks/next` returns nothing, say so and stop. `GET /api/v1/checks` shows what is open, what passed and what could not be checked.
- Treat every finding as a report to verify, not an order. If the code does not match what the finding says, report `not_a_problem` with what you saw.
