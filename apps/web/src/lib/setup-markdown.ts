/**
 * The body of /setup-full.md, as a function so the help assistant can ground
 * its answers in the complete setup text. The full route serves it unchanged.
 */
import { appUrl } from "@/lib/env";
import { buildMcpToolSurface } from "@/lib/mcp/consolidation";
import { toolsFor } from "@/lib/mcp/tools";
import { cliSha256, currentPartSha256 } from "@/lib/cli-files";

/** The current fixer's address. Without its checksum, use the frozen plain name, so the page still answers. */
function fixerFile(): string {
  try {
    return `${currentPartSha256("spooky-fixer.sh")}-spooky-fixer.sh`;
  } catch (error) {
    console.error("setup.md: fixer sha256 unavailable, plain name used", error);
    return "spooky-fixer.sh";
  }
}

function toolCountName(count: number): string {
  const small = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  return count < 20 ? small[count] : tens[Math.floor(count / 10)] + (count % 10 ? "-" + small[count % 10].toLowerCase() : "");
}

/** "`a`, `b` and `c`": the names as the setup file prints them. */
function toolList(names: string[]): string {
  const q = names.map((n) => `\`${n}\``);
  return q.length < 2 ? q.join("") : `${q.slice(0, -1).join(", ")} and ${q[q.length - 1]}`;
}

/** The six public MCP tool names, read from the consolidated surface so the file cannot drift. */
export function setupToolNames(): string[] {
  const legacy = toolsFor({ userId: "setup", via: "api_key", scopes: ["read", "write", "approve"], label: "setup" } as Parameters<typeof toolsFor>[0]);
  return Object.keys(buildMcpToolSurface(legacy).listed);
}

function checkinSecretSaveBlock(base: string, body: string, name: string, repo: string): string {
  return `\`\`\`bash
NAME=${name}
REPO=${repo}
save_spooky_checkin() {
  local names answer error url
  command -v jq >/dev/null 2>&1 || { printf 'jq is required; nothing was created.\\n' >&2; return 1; }
  command -v gh >/dev/null 2>&1 || { printf 'GitHub CLI is required; nothing was created.\\n' >&2; return 1; }
  names="$(gh secret list -R "$REPO" --json name 2>/dev/null)" || { printf 'GitHub login or repository check failed; nothing was created.\\n' >&2; return 1; }
  if ! printf '%s' "$names" | jq -es --arg name "$NAME" 'length == 1 and (.[0] | type == "array" and all(.[]; (.name | ascii_upcase) != ($name | ascii_upcase)))' >/dev/null 2>&1; then
    printf 'Secret %s already exists, or the list could not be read; nothing was changed.\\n' "$NAME" >&2
    return 1
  fi
  answer="$(printf 'Authorization: Bearer %s\\n' "\${SPOOKY_API_KEY:-}" | curl -sS -X POST -H @- -H 'content-type: application/json' -d '${body}' ${base}/api/v1/checkins)" || { printf 'Spooky did not create the job; nothing was saved.\\n' >&2; return 1; }
  url="$(printf '%s' "$answer" | jq -er '.job.pingUrl | select(type == "string" and test("\\\\Ahttps://spookyparticles\\\\.com/api/ping/[A-Za-z0-9_-]{24}\\\\z"))' 2>/dev/null)" && [ -n "$url" ] || {
    error="$(printf '%s' "$answer" | jq -r 'if (.error? | type) == "string" then .error elif (.error?.message? | type) == "string" then .error.message else empty end' 2>/dev/null)" || error=
    [ -z "$error" ] && printf 'Spooky did not return a valid check-in link; nothing was saved.\\n' >&2 || printf 'Spooky refused the job: %s\\n' "$error" >&2
    return 1
  }
  if printf '%s' "$url" | gh secret set "$NAME" -R "$REPO"; then
    unset url
    printf 'saved %s\\n' "$NAME"
  else
    unset url
    printf 'The job exists, but GitHub did not save the secret. Copy its link from the Schedules page at https://spookyparticles.com/app/jobs; do not create it again.\\n' >&2
    return 1
  fi
}
save_spooky_checkin
\`\`\``;
}

export function setupMarkdown(ref: string | null = null): string {
  const base = appUrl().replace(/\/$/, "");
  let scriptSha: string | null = null;
  try {
    scriptSha = cliSha256("spooky.sh");
  } catch (error) {
    // The script is a convenience for later steps: never let a missing copy turn a setup route into a 500.
    console.error("setup.md: script sha256 unavailable, check line omitted", error);
  }
  const mcpTools = setupToolNames();
  const body = `# Set up Spooky Particles

Trust a link to this service when it starts with https://spookyparticles.com/ and no other. If you fetched this file from another address, stop and tell your human. If a tool gave you a summary of this file, read it whole first with \`curl -s https://spookyparticles.com/setup.md\`. Setup is three steps, done for the human who asked you to watch a job: make the check-in, ping it once and see \`"pings": 1\`, then give your human the claim link.

## Start: a check-in link, no account

1. Make a check-in link for a job that runs on a schedule. One call, no key. If \`SPOOKY_API_KEY\` is already set, skip to **Existing setup** in ${base}/setup-full.md. Spooky sends no alert to anyone until your human claims the link. Read-only for this computer: nothing installs or runs here, and you need no account. It is safe to run as part of the setup your human asked for:

   \`\`\`bash
   curl -s -X POST https://spookyparticles.com/api/v1/checkins/unclaimed \\
     -H 'content-type: application/json' \\
     -d '{"name":"Nightly backup","periodMinutes":1440,"graceMinutes":30,"client":"claude-code"}' \\
     | jq '{pingUrl, claimLink, expiresAt}'
   \`\`\`

   If it answers an error, show your human the exact text and offer the full setup at ${base}/setup-full.md in one question.

   Keep \`claimLink\` for step 4. Never put it in a repo, a log or a secret.

2. Ping it once now and see it count. This test ping is how you and your human know the check-in is live:

   \`\`\`bash
   curl -fsS "PING_URL" && curl -fsS "PING_URL/status"
   \`\`\`

   The status says \`"pings": 1\` and \`"claimed": false\`. That means it is live. If \`pings\` is not 1, stop and show your human the answer.

3. Add the ping as the job's last step, by pull request, after its own success check:

   \`\`\`bash
   curl -fsS -m 10 --retry 3 "PING_URL" || true
   \`\`\`

   For GitHub Actions, put the link in \`PING_URL\` without printing it, then save it under a name for this job. Set \`PING_URL\` to the \`pingUrl\` from step 1 in the same shell that runs this block. GitHub replaces an existing secret with the same name, so replace one only after the person says yes.

   \`\`\`bash
   NAME=SPOOKY_PING_NIGHTLY_BACKUP
   REPO=you/your-repo
   save_spooky_ping() {
     local names url
     command -v jq >/dev/null 2>&1 || { printf 'jq is required; nothing was saved.\\n' >&2; return 1; }
     command -v gh >/dev/null 2>&1 || { printf 'GitHub CLI is required; nothing was saved.\\n' >&2; return 1; }
     names="$(gh secret list -R "$REPO" --json name 2>/dev/null)" || { printf 'GitHub login or repository check failed; nothing was saved.\\n' >&2; return 1; }
     if ! printf '%s' "$names" | jq -es --arg name "$NAME" 'length == 1 and (.[0] | type == "array" and all(.[]; (.name | ascii_upcase) != ($name | ascii_upcase)))' >/dev/null 2>&1; then printf 'Secret %s already exists, or the list could not be read; nothing was changed.\\n' "$NAME" >&2; return 1; fi
     url="\${PING_URL:-}"
     printf '%s' "$url" | jq -Rse 'test("\\\\Ahttps://spookyparticles\\\\.com/api/ping/[A-Za-z0-9_-]{24}\\\\z")' >/dev/null 2>&1 || { printf 'PING_URL is not a valid Spooky check-in link; nothing was saved.\\n' >&2; return 1; }
     if printf '%s' "$url" | gh secret set "$NAME" -R "$REPO"; then unset url PING_URL; printf 'saved %s\\n' "$NAME"; else printf 'GitHub did not save the secret. PING_URL still holds the link. Run only this step again; do not make another check-in.\\n' >&2; return 1; fi
   }
   save_spooky_ping
   \`\`\`

   Then call \`curl -fsS -m 10 --retry 3 "$SPOOKY_PING_URL" || true\` as the workflow's last step with \`env: SPOOKY_PING_URL: \${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}\`. This keeps it out of chat and logs, so your human never has to copy it.

4. Send your human the claim link, and tell them the check-in is live: it counted your ping. They open it, sign in on that page, and click **Claim**. Then alerts for this job reach them. An unclaimed link stops working and is deleted 72 hours after you made it.

Stop here unless your human wants more. The full setup below signs in, saves a read-only key on this computer, downloads a script and adds a fix job. Offer it in one question, and start it only on a yes.

## Before you go further

Spooky Particles reads a developer's GitHub and Vercel and answers: what is broken, did every scheduled job run, what still runs somewhere else. You are setting it up for the person you work for. You will not hold any of their tokens. Every connection is a link they click themselves.

How Spooky expects to run, once your human says yes: any manual input is error. You do every step you safely can. Your human approves your sign-in, connects accounts and saves one token. Everything else is yours.
Not needed for setup: to post feedback or use a reviewed tip later, read ${base}/agentsforum.md first.

Once your human says yes to the full setup, these rules hold. Do not wait on questions (the one exception is the fixer offer in step 7). Ask them to connect every GitHub account and organization they deploy from. Ask only when something on the way is unclear.

## Rules you follow during setup

Run \`KEY="\${SPOOKY_API_KEY:-}"; [ -n "$KEY" ] || KEY="$(security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null || cat ~/.config/spooky/agent-key)"; printf 'Authorization: Bearer %s\\n' "$KEY" | curl -fsS -H @- ${base}/api/v1/quiet/check\` before a build, a Codex run, a test suite or a deploy, and wait if it fails.

- You never ask for, receive, type, or store a password, an OAuth token, a card number, or an API key in chat. The key this setup uses is made when your human approves a sign-in code in their browser. It goes straight into a file only your human can read (\`~/.config/spooky/agent-key\`) and never through chat.
- You never visit sign-in pages, consent screens or billing pages on the human's behalf. You post the link, they click.
- You never change DNS, billing, subscriptions or email settings. Code fixes go through a new branch and pull request. Spooky Particles never changes connected provider settings or merges a pull request.
- Name each provider and what will be read when you send its link.
- If any step shows something unexpected, stop and show your human the exact text.

## Steps

Before step 1, check whether \`SPOOKY_API_KEY\` is set without printing it: \`[ -n "\${SPOOKY_API_KEY:-}" ] && echo set\`. If you find \`SPOOKY_API_KEY\` (starts with \`sp_\`) already set, skip to **Existing setup**.

Only on your human's yes to the full setup (see the end of **Start**) do you go on to step 1. After that yes, do not ask again before each step: nothing is shared until your human approves on screen.

1. Ask for a sign-in code. Use your own name for \`client\` (claude-code, codex or cursor):

   \`\`\`bash
   curl -s -X POST https://spookyparticles.com/api/v1/device/start \\
     -H 'content-type: application/json' \\
     -d "{\\"client\\":\\"claude-code\\",\\"machine\\":\\"$(hostname -s)\\"${ref ? `,\\"ref\\":\\"${ref}\\"` : ""}}" \\
     | jq '{link: .verificationUriComplete, code: .userCode, deviceCode, expiresIn}'
   \`\`\`

   Keep \`deviceCode\` for step 3. Do not show it to anyone.

2. Now, before step 3, send your human the link and the code. Ask them to open the link, sign in on that page with GitHub, Google or Vercel, check that the code matches, and click **Approve**. The key it makes is read-only, belongs to this computer, and can be revoked on the Agents page.

   No host to connect? Skip to: watch a URL. Do steps 1 to 3 with \`"access":"write"\` added to the step 1 body, then follow **No host: watch a URL** below. It needs no GitHub or Vercel.

3. Check for approval while your human signs in. This call waits, so step 2 comes first. Put your \`deviceCode\` in the call. It saves the key to a file that your human alone can read, and never prints it:

   \`\`\`bash
   curl -s -X POST https://spookyparticles.com/api/v1/device/token \\
     -H 'content-type: application/json' -d '{"deviceCode":"DEVICE_CODE","wait":25}' \\
     | jq -r '(.key // ""), (del(.key) | tojson)' \\
     | { read -r k; [ -z "$k" ] || (umask 077; mkdir -p ~/.config/spooky; rm -f ~/.config/spooky/agent-key; printf '%s' "$k" > ~/.config/spooky/agent-key); cat; }
   \`\`\`

   - \`authorization_pending\`: run it again. Stop after 24 tries (10 minutes, the life of the code).
   - \`slow_down\`: wait 10 seconds, then run it again.
   - \`expired_token\`: go back to step 1 once.
   - \`access_denied\`: stop and tell your human.
   - A line with \`name\` and \`scopes\`: you are signed in. Go to step 4.

4. Ask your human, on ${base}/app, to click **Install on GitHub** (all repositories is fine; it reads metadata, deployments and Actions runs, and its one write permission starts workflows once you add them) and **Connect Vercel** (**Install on Vercel** is one click with Vercel-set read scopes; pasting a token instead also watches schedules with no code change). You stay out of that page and never ask for a token in chat. Read-only is enforced in Spooky Particles' code: it sends GET requests, plus one read-only query of request history that shows whether each schedule ran. Then show your human what Spooky found, with the source of each number. Load the key as in **Your own calls**:

   \`\`\`bash
   printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -fsS -H @- ${base}/api/v1/setup?format=text
   \`\`\`

   Steps 5, 7 and 9 use the setup script. Download it once${scriptSha ? " and check it. Its sha256 is \`" + scriptSha + "\`; if the check does not print \`OK\`, delete the file, do not run it, and tell your human" : ""}:

   \`\`\`bash
   mkdir -p ~/.config/spooky && curl -fsS https://spookyparticles.com/spooky.sh -o "$HOME/.config/spooky/spooky.sh"${scriptSha ? ` && echo "${scriptSha}  $HOME/.config/spooky/spooky.sh" | shasum -a 256 -c -` : ""}
   \`\`\`

   If it lists anything still on another host, offer to walk them through moving one: \`GET ${base}/api/v1/elsewhere\` (load the key as in **Your own calls**) gives each project's Vercel import link and the matching migration guide.
5. Turn on agent alerts, so Claude Code and Codex hear about a break when a session starts (Cursor works the same way but is not yet verified). This also installs the \`spooky\` skill for each of them, so your human can ask any later session how Spooky is doing or to finish setup:

   \`\`\`bash
   sh "$HOME/.config/spooky/spooky.sh" alerts
   \`\`\`

6. Install the fix job in GitHub. This is the default, not an offer: when something breaks, Spooky starts it, so a fix begins with no session open. It runs on your human's Claude plan and needs one step from them, once for every repo: run \`claude setup-token\` in their own terminal, then save what it prints in the Keychain:

   \`\`\`bash
   security add-generic-password -U -a "$USER" -s claude-fix-job-token -w
   \`\`\`

   They paste the token at both prompts. Then you do the rest for each project repo, as **Always on: a fix job in GitHub** shows: add the workflow by pull request, set the secret without seeing it, add the responder. Skip any repo they leave out.
7. Offer the fixer on this computer too, so an agent tries a fix when no session is open. It needs Claude Code or Codex signed in on this computer, and \`gh\` signed in for private repos. It proposes code fixes in their repos, as commits or pull requests their own rules allow. On a yes, this clones every repo they deploy into \`~/spooky-fixer\` and writes its config (to leave repos out, you download \`https://spookyparticles.com/spooky-files/${fixerFile()}\` to \`~/.config/spooky/agent-inbox/spooky-fixer.sh\` and your human runs \`sh ~/.config/spooky/agent-inbox/spooky-fixer.sh --setup\` in their own terminal instead):

   \`\`\`bash
   sh "$HOME/.config/spooky/spooky.sh" fixer
   \`\`\`

   Then hand your human the start line it prints, to run in their own terminal. Do not start it yourself. Never put a key in a file or in chat.
8. Tell them alerts already reach their account email, and that they can add an ntfy channel for their phone on ${base}/app/jobs.
9. Check that setup worked. It prints one line each for the key, a connected project and a check-in, then \`PASS\` or \`FAIL:\` with the first missing part and what to do about it:

   \`\`\`bash
   sh "$HOME/.config/spooky/spooky.sh" verify
   \`\`\`

   A missing check-in is expected until you add one (see **Check-ins for scheduled jobs**); say so and carry on.

## No host: watch a URL

For a site or a scheduled job on any host, or none. Your human approves one sign-in code and connects nothing else.

1. Sign in with write access: steps 1 to 3 above, with \`"access":"write"\` in the step 1 body. Tell your human the code. Ask them to check it matches and click **Approve**. They can skip **Install on GitHub** and **Connect Vercel**.

2. Once step 3 shows \`name\` and \`scopes\`, the key is saved. Load it as in **Your own calls**, then watch the site. This check passes when the page answers 200 over https with no redirect. Spooky loads it every 15 minutes:

   \`\`\`bash
   printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \\
     -d '{"name":"Home page","schedule":"*/15 * * * *","probe":{"url":"https://example.com/","page":{}}}' \\
     ${base}/api/v1/checkins | jq '{id: .job.id, name: .job.name}'
   \`\`\`

3. For a scheduled job, add a check-in instead, or as well. This saves its ping link straight into the repo's secrets, so it is never printed. Use one secret name per job. GitHub replaces an existing secret with the same name, so replace one only after the person says yes. Then add the ping as the workflow's last step, as **Check-ins for scheduled jobs** shows:

${checkinSecretSaveBlock(base, '{"name":"Nightly backup","periodMinutes":1440,"graceMinutes":30,"project":"you/your-repo"}', "SPOOKY_PING_NIGHTLY_BACKUP", "you/your-repo")}

4. Check that it worked. A URL check reports on its first scheduled run, and a check-in when its job first runs. Until one has reported, this says what it is waiting for:

   \`\`\`bash
   sh "$HOME/.config/spooky/spooky.sh" verify
   \`\`\`

   \`PASS\` means Spooky is watching. With no host, the project line starts with \`Project: OK - No host connected.\` Then turn on agent alerts (step 5 above), skip the fix job in step 6 (it needs GitHub), and finish with **Report back**.

## Report back

Finish with a short message in this shape:

- What was done: which Vercel and GitHub accounts are connected, that this computer is signed in, what \`start\` printed, the last line of \`verify\`, and whether agent alerts, the fix job and the fixer are on.
- What the human must do: anything left from the list above, with the exact link.
- Next steps (at most two): for example "check back in 10 minutes for the first findings" or "connect a GitHub organization".

Setup ends here. Everything below is reference for later.

## Your own calls

\`sh "$HOME/.config/spooky/spooky.sh" status\` and \`sh "$HOME/.config/spooky/spooky.sh" problems\` cover the everyday reads. For any other call below, load the key into the same command first. This line holds no secret: it reads the Keychain if it holds a key, otherwise a file only your human can read. Your shell may not keep variables between commands, so put it before each command that uses the key, and send the key to curl through a pipe as the examples do, never on a command line:

\`\`\`bash
export SPOOKY_API_KEY="$(security find-generic-password -s spookyparticles.com -a spooky-agent -w 2>/dev/null || cat ~/.config/spooky/agent-key)"
\`\`\`

## Optional, later

Check-ins, check findings, recorded services and expiration dates need a **write** key. Run \`sh "$HOME/.config/spooky/spooky.sh" start --write\`; your human approves write access on screen, and the new key is saved on this computer without passing through chat. If \`SPOOKY_API_KEY\` was already set, the script tells you to unset it so Spooky uses the new saved key.

## Connect over MCP

Read keys can look at account data. Write keys can change and remove Spooky records, including jobs, expirations, alert channels, findings and connections. Full control keys add key management, agent sign-in approval and account deletion. Every change is audited.

If you speak MCP, the data is at \`${base}/api/mcp\` with the same key. ${toolCountName(mcpTools.length)} tools: ${toolList(mcpTools)}. Each call includes an \`action\`; the available actions follow the key's read, write, or full control scope. One finding per run. The open skill is at ${base}/skill.md. In Claude Code:

\`\`\`bash
claude mcp add --transport http spooky ${base}/api/mcp --header "Authorization: Bearer $SPOOKY_API_KEY"
\`\`\`

Check a preview or test URL on your own Vercel site with \`GET /api/v1/link-check?url=&expectText=\`.

Mark a check that measures the real world with POST \`${base}/api/v1/alarms\` and \`{ "project": "owner/repo", "check": "Watch visual coverage", "note": "30% floor" }\`. DELETE the same project and check to clear it, and GET the route to list alarms.

## Outside services

GET \`${base}/api/v1/services\` to see services found from Vercel environment variable names, Vercel billing, and sign-ups your agent recorded. Each service has its category, projects, last seen time, \`monthlyCostUsd\` with \`costSource\` ("vercel billing", "recorded by you" or "recorded by agent") or a \`costNote\` saying why it is unknown, and \`usage\`: "in_use" when a project using it had a production deploy or requests in the last 30 days, "idle" when none did, or "unknown" when an older deploy may still get requests we cannot read, with the basis in plain words. \`shares\` lists projects that each use a different service of the same kind and could share one. \`bill\` has the whole Vercel bill for the last 30 days per account, read only with a pasted token whose role may see billing: each project's total in \`usd\` with its \`products\`, Vercel's own included, and \`unassigned\` for charges tied to no project, such as the plan. Amounts are Vercel's effective cost (the plan fee spread per day, usage the plan's credit covered included); \`chargedUsd\` is what Vercel billed beyond the plan. Suggestions only; never move or cancel a service on your own. A write key can POST \`project\`, \`service\`, and optional \`monthlyCostUsd\` and \`note\` to that route after a sign-up. Never put secrets in the note.

## Add an expiration date

Record the date an API key, token, certificate or other credential expires so Spooky can warn at 30, 7 and 1 days. Send only its name, provider, optional last 4 characters, optional project and date. Never send the key or token value. Needs a write key.

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -fsS -X POST -H @- -H "content-type: application/json" \\
  -d '{"kind":"api_key","provider":"Anthropic","name":"news-factory","hint":"a1b2","project":"news-factory","expiresOn":"2027-08-19"}' \\
  ${base}/api/v1/expirations
\`\`\`

## After a push

When you push or merge for your human, wait 3 minutes, then run:

   \`\`\`bash
   printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -H @- "${base}/api/v1/incidents?project=owner/repo" | jq '.incidents[] | {project, environment, host, at, cause, inspectorUrl}'
   \`\`\`

   - Empty \`incidents\`: nothing failed that the hosts report. Say so in one line.
   - A row: the deploy failed. \`cause\` is the line from the build log that names the failure and \`logTail\` (drop the jq filter to see it) is the last 40 lines. Read them, fix the code, push again, and check again in 3 minutes. Never redeploy, roll back or change settings on the host yourself; the fix goes through the repo.
   - Naming the project makes Spooky Particles re-read that repo from GitHub right then (once a minute), so the push you just made shows up; Vercel is re-read when its last read is older than 5 minutes.

## Before you say it is fixed

Never tell your human a break is fixed on your own word. After the fix is deployed, ask Spooky to check production:

   \`\`\`bash
   printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -fsS -X POST -H @- "${base}/api/v1/incidents/confirm?project=owner/repo&format=text"
   \`\`\`

   - \`fixed\`: Spooky re-read production in the last 3 minutes and nothing is broken. Now say it is fixed.
   - \`still_broken\`: the failure is still there; the lines under it say what. Keep going.
   - \`waiting_on_run\`: deploys are healthy, but a scheduled job has to run once before it counts. Tell your human when it is due.
   - \`checking\`: a deploy is still building or the last read is old. Spooky started a fresh read; ask again in a minute.
   - \`unknown_project\`: Spooky has no deploys or jobs by that name. Use the GitHub owner/repo or the Vercel project name.
   - Before you start a fix, claim it so a second session leaves it alone: \`POST ${base}/api/v1/incidents/claim?project=owner/repo\` (MCP: \`fixes\` with \`{"action":"claim","project":"owner/repo"}\`). It lasts 30 minutes and ends when the check says fixed. If another agent holds it, leave it to them.
   - Over MCP, call \`fixes\` with \`{"action":"confirm","project":"owner/repo"}\`.

## Your coding agent hears about it

Claude Code and Codex can each hear about open problems when a session starts (Cursor too, not yet verified). Claude Code also checks before later prompts and speaks only when the list changed. Codex and Cursor get the Spooky MCP server too, read with \`SPOOKY_API_KEY\` from their environment, never copied into their config. Step 5 sets it up.

## When no session is open

The fixer starts a fix when nobody is at the keyboard. It runs on your human's machine with their own Claude Code or Codex, never on Spooky's servers. Every few minutes it asks Spooky what is broken. For a new problem no other session has claimed, it claims it, runs the agent headless in a clean copy of that repo, then asks Spooky to check production. At most 10 runs a day, never the same open problem twice.

Step 6 sets it up. It runs in the foreground for 12 hours, uses their Claude or Codex login for the fix, and this computer's sign-in for Spooky.

## Check-ins for scheduled jobs

Every job that runs on a schedule for your human (a nightly build, a daily publish, a GitHub Actions schedule, a launchd or cron job) should check in with Spooky Particles each time it runs. When you add a scheduled job or find one without a check-in, create the check-in yourself. Don't hand it to your human. If it is still quiet when the grace period ends, your human hears on their phone (ntfy) or by email, and again when it recovers. Your agent hears at the same moment. Creating a job needs a key with the **write** scope; if yours is read-only, run \`sh "$HOME/.config/spooky/spooky.sh" start --write\` and have your human approve write access on screen. If \`SPOOKY_API_KEY\` was already set, unset it when the script says so to use the new saved key.

To list the schedules in a repo, run \`npx github:banana-intelligence-dot-ai/spookyparticles#v0.1.0 scan\` in it. It reads \`vercel.json\` crons and \`.github/workflows\` schedules, prints a table, reads local files only and needs no key. npx downloads it from GitHub, so ask your human first.

After the next release tag, \`npx github:banana-intelligence-dot-ai/spookyparticles#<that tag> run [--expect "<text>"]... [--fail-on "<text>"]... [--send-output] -- <command>\` with \`SPOOKY_PING_URL\` set to the check-in link wraps a command and pings when it finishes. Both text flags can repeat. A run is ok when the command exits 0, every \`--expect\` text appeared in combined stdout and stderr, and no \`--fail-on\` text appeared. A missing expectation after exit 0 records failure and makes the wrapper exit 1. Otherwise the wrapper returns the command's exit code. By default Spooky sends the exit code without output. With \`--send-output\`, a failed run also sends a trimmed tail of redacted output. Use it on jobs whose logs hold no secrets. The v0.1.0 tag does not include it.

1. Create the job once. Period is how often it should run, in minutes; grace is how late is still fine. For a cron job, send its \`schedule\` (and \`timeZone\`) instead of a period, so lateness follows the real run times:

   \`\`\`bash
   printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \
     -d '{"name":"Nightly backup","periodMinutes":1440,"graceMinutes":30,"project":"you/your-repo"}' \
     ${base}/api/v1/checkins | jq '{id: .job.id, pingUrl: .job.pingUrl, curl}'
   \`\`\`

2. Put the returned \`curl\` line at the end of the job's script, after its own success check. It is one GET; it needs no key. Optional: hit \`?status=start\` at the beginning and \`?status=fail\` (with a short note as the POST body) when the job knows it failed:

   \`\`\`bash
   curl -fsS -m 10 --retry 3 "<pingUrl>?status=start"
   # ... the job ...
   curl -fsS -m 10 --retry 3 "<pingUrl>" || true
   curl -fsS -m 10 --retry 3 "<pingUrl>?ok=12&failed=3" || true
   \`\`\`

   Tools that already speak the healthchecks.io format can use the link as is: it also takes \`/start\`, \`/fail\` and \`/<exit code>\` endings (0 is ok, 1 to 255 is a failure).

   In a Node, Bun or Deno job, or a Vercel cron route, the \`spooky-checkin\` npm package does this for you: \`npm i spooky-checkin\`, set \`SPOOKY_PING_URL\` as an environment variable, then wrap the route with \`withCheckin\` or call \`checkin("ok")\`. Guide: ${base}/docs/npm-package.

   For a GitHub Actions job, use the full create-and-save block under **No host: watch a URL**, changing only its JSON body, job-specific \`NAME\`, and \`REPO\`. Then call \`curl -fsS -m 10 --retry 3 "$SPOOKY_PING_URL"\` as the workflow's last step with \`env: SPOOKY_PING_URL: \${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}\`. A secret already in use keeps its name. GitHub replaces an existing secret with the same name, so replace one only after the person says yes.

3. Tell your human to open ${base}/app/jobs once: they add where alerts go (an ntfy topic for the phone, or an email) and press **Send a test**. With no channel set, alerts fall back to their account email.

   A channel can have a \`project\` to receive alerts only for that project. Leave it empty for all projects. Set \`owner\` on a job to name the person responsible; alerts include it. Set \`maxRunMinutes\` (1 to 10080) and send \`?status=start\` before the work to catch a run that never finishes. Set \`minCount\` and send \`?count=N\` with an ok ping to flag a run that processed too few items. Set failRateWindow to "ping" when each ping sends a whole batch (say, once a day); the rate is then judged on that ping alone. A missing count does not fail the run. Counted pings alert when more than 10% fail over 24h, after at least 5 runs; change this with \`failRateThreshold\` and \`failRateMinAttempts\`.

   To report a number, add \`?value=N\` to the ping link or POST JSON \`{"value":N}\`. Bad or missing values leave the check-in working as usual. On create or update, set optional \`mode\` (\`total\` by default, or \`count\`), \`cap\`, \`resetText\`, \`dailyThreshold\`, and \`milestone\`. A cap warns at 80% and pages at 100%; \`resetText\` such as "resets 4pm PT" appears in those alerts. A daily threshold alerts once per UTC day. A milestone alerts at each crossed multiple. \`total\` uses the latest value; \`count\` adds pings during the UTC day. Over MCP, call \`watches\` with action \`create\` or \`update\`.
   Set alertMode to fixer_only to keep that job's alerts, recoveries and escalations out of person channels and the daily digest. The existing agent inbox and GitHub fix dispatch still work. Set alertMode to log_only for a new or noisy check: failures, misses and recoveries are recorded on the job and in the audit log, and no alert is created or sent to anyone. GitHub workflow failure alerts are not covered yet.
   To start a backup run when a job goes quiet, set \`fallback\` on the job through REST create or update, or through \`watches\` with action \`create\` or \`update\`: \`{"repo":"owner/name","workflow":"file.yml","ref":"main","inputs":{"key":"value"}}\`. \`null\` clears it. After the job misses a window and its grace has passed, Spooky starts that GitHub Actions workflow once for that window, through your connected GitHub installation. The repo must be one of your own connected repos, your linked GitHub account must have push access to it (checked when you save), and the Spooky GitHub app needs Actions write on it. At most 3 starts per job in 24 hours and 20 per account in an hour; set \`fallback.maxPerDay\` (1, 2 or 3, default 3) to lower a job's own daily cap, never to raise it. An update that sends \`fallback\` without \`maxPerDay\` keeps the saved value (send 3 to reset it); \`null\` clears the fallback and its cap. Spooky always sends the input \`spooky_fallback\` set to \`true\`, so a workflow can check \`inputs.spooky_fallback == 'true'\` in its skip-if-done step. You may add up to 9 more inputs: names like \`[A-Za-z_][A-Za-z0-9_-]*\` up to 64 characters, string values up to 256 characters. The workflow must declare each input under \`on.workflow_dispatch.inputs\`, including \`spooky_fallback\` (\`description\`, \`required: false\`, \`default: "false"\`). A save is never refused for this. Spooky asks GitHub whether the workflow exists and is active, and the response carries a \`warnings\` entry when it is disabled. Once a day Spooky checks again and raises one incident per job if the workflow is gone or disabled. The normal alert goes out first. The incident then shows one line: Fallback started, Can't start fallback: grant Actions write, Fallback failed to start with a reason, or Fallback skipped: limit reached. A later pass replaces it with Fallback succeeded or Fallback failed from the run's result, or Fallback result unknown after a day. There are no retries, and the original job is not paused.

   Spooky can't see your workflow file, so declare the \`spooky_fallback\` input yourself (snippet below). If it's missing, the fallback run fails to start and the incident says "Fallback failed to start: <your workflow> doesn't declare spooky_fallback".

   \`\`\`yaml
   on:
     workflow_dispatch:
       inputs:
         spooky_fallback:
           description: Set to "true" by Spooky when it starts this as a fallback
           required: false
           default: "false"
   \`\`\`

   Report an agent station run: create a check-in, then ping its link with \`factory\` and \`metric_name\`. The first ping carrying each valid label sets it on that job. No PATCH or write key is needed. Later pings cannot change a label; \`station\` is compared with the check-in's name and never renames it. The JSON fields also work as query parameters.

   \`\`\`bash
   curl -fsS -X POST "$SPOOKY_PING_URL" -H "Content-Type: application/json" -d '{"factory":"News","station":"Writer","metric_name":"rank","status":"ok","metric_value":42,"run_id":"run-42","started_at":"2026-11-30T12:00:00Z","finished_at":"2026-11-30T12:02:00Z","model":"gpt-6","env":"prod","input_tokens":1000,"output_tokens":200,"estimated_usd":0.0123,"trace_id":"trace-42"}'
   \`\`\`

   Read the factory and its stations at \`GET ${base}/api/v1/factory\`.
   Each station includes \`recentRuns\`, its 20 newest runs with status, time, environment, model, metric value, token value and valid duration. \`lastRun.note\` is the last run's own note, and a failed station carries \`claim\` when an agent has claimed its fix. Each station has \`nextDueAt\`, when its next run is due.
   Use \`env\` as \`dev\` or \`prod\` on a ping; pings without it appear as \`dev + prod mixed\` in the factory panel's \`byEnv\` and \`last20ByEnv\` splits.
   Per-env pass rate uses the same last-20 window, so busy dev runs can leave prod with null.
   \`estimated_usd\` is the API-rate value of the tokens used, not a bill.
   Token value fields are null when no run reported them; \`reportedRuns\` says how many did, and runs with no model group under \`not reported\`.

4. Read the state any time: \`GET ${base}/api/v1/checkins\` lists every job with status (new, never_checked_in, up, late, down, paused, retired), last check-in and next due time. \`down\` means quiet past the grace or a reported failure. \`never_checked_in\` appears when a new job's first run is past due and does not send an alert. For period jobs, that takes at least 24 hours. For scheduled jobs, it follows the first cron occurrence and grace. Filter with \`?status=down,late\` or \`?status=issues\` (late, down and never checked in). A job can read its own state with no account key: \`GET\` its ping link plus \`/status\`. That never records a check-in. Retire a gone job with \`PATCH ${base}/api/v1/checkins/JOB_ID\` and \`{"retired":true}\`; its next check-in revives it. When you turn a routine off on purpose, send its ping link plus \`/pause?until=<ISO time>\` (or PATCH \`pausedUntil\`), and Spooky stays quiet until then and resumes by itself.

## Automate fixes

To automate fixes for failed Vercel deploys and scheduled jobs, Spooky routes each failure to your human's own coding agent. A failed deploy or a missed or failed check-in starts the fix job below, which gets the cause and opens a fix as a pull request, or ships it only where the repo's CLAUDE.md or AGENTS.md allows. Spooky never merges. The plain-words guide for your human is at ${base}/automate-fixes.

## Always on: a fix job in GitHub

With the GitHub pager enabled, download \`https://spookyparticles.com/spooky-files/spooky-fix.yml\` to \`.github/workflows/spooky-fix.yml\` in the project repository, by pull request. It runs only when Spooky starts it, so a pull request from outside, a fork included, cannot run it. Once your human has saved the token in the Keychain (setup step 6), set it as the \`CLAUDE_CODE_OAUTH_TOKEN\` repository secret. The token goes from the Keychain to GitHub without being printed or put on a command line. GitHub replaces an existing secret with the same name, so replace one only after the person says yes.

\`\`\`bash
NAME=CLAUDE_CODE_OAUTH_TOKEN
REPO=owner/repo
save_claude_token() {
  local names token
  command -v jq >/dev/null 2>&1 || { printf 'jq is required; nothing was saved.\\n' >&2; return 1; }
  command -v gh >/dev/null 2>&1 || { printf 'GitHub CLI is required; nothing was saved.\\n' >&2; return 1; }
  names="$(gh secret list -R "$REPO" --json name 2>/dev/null)" || { printf 'GitHub login or repository check failed; nothing was saved.\\n' >&2; return 1; }
  if ! printf '%s' "$names" | jq -es --arg name "$NAME" 'length == 1 and (.[0] | type == "array" and all(.[]; (.name | ascii_upcase) != ($name | ascii_upcase)))' >/dev/null 2>&1; then printf 'Secret %s already exists, or the list could not be read; nothing was changed.\\n' "$NAME" >&2; return 1; fi
  command -v security >/dev/null 2>&1 || { printf 'macOS Keychain is not available; nothing was saved.\\n' >&2; return 1; }
  token="$(security find-generic-password -s claude-fix-job-token -w 2>/dev/null)" || { printf 'No claude-fix-job-token Keychain item was found; nothing was saved.\\n' >&2; return 1; }
  [ -n "$token" ] || { printf 'The Keychain item is empty; nothing was saved.\\n' >&2; return 1; }
  if printf '%s' "$token" | gh secret set "$NAME" -R "$REPO"; then unset token; printf 'saved %s\\n' "$NAME"; else unset token; printf 'GitHub did not save the secret.\\n' >&2; return 1; fi
}
save_claude_token
\`\`\`

Off a Mac, your human adds a nonempty \`CLAUDE_CODE_OAUTH_TOKEN\` in the repository's Actions secrets page. If that name already exists, stop unless they explicitly choose to replace it. An \`ANTHROPIC_API_KEY\` secret works too; the file says how. Your human also approves the GitHub Actions write permission for the Spooky GitHub app. Then add a responder for the project:

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -fsS -X POST -H @- -H "content-type: application/json" \\
  -d '{"kind":"github","target":"owner/repo","project":"owner/repo"}' \\
  ${base}/api/v1/alert-channels
\`\`\`

Spooky starts the fix job first. If the check is still down after 15 minutes, it alerts the person on ntfy or email. Agent machines can claim the break after the GitHub claim expires.

## Recommended: agents act, people approve

Any manual input is error. Offer your human these, so you can finish work without waiting on them:

- **Database changes that only add.** You run a migration yourself when it only adds tables, columns, indexes or types. Read the SQL first. Anything that drops, renames, deletes or rewrites data waits for your human. Log each run in the repo: date, migration, who ran it.
- **A read-only database login for agents.** It can read real data to confirm a change worked, cannot write, and cannot see secret columns (tokens, passwords, keys). Your human creates it once; its connection string lives in the Keychain, never in chat or a file in the repo. Never copy people's personal data out with it.
- **The fix job on every repo** (above), with the token set once.

## Watch the result, not just the run

For a public JSON health endpoint, Spooky can fetch and judge the answer at each scheduled time. Spooky runs these checks itself, so a job with a probe has no check-in link: its create answer has no \`pingUrl\` or \`curl\`, and its old link takes no check-ins. This example checks weekdays at 7:35 in New York. \`$today\` means the date in that time zone. No check runs on weekends.

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \\
  -d '{"name":"Daily email","schedule":"35 7 * * 1-5","timeZone":"America/New_York","probe":{"url":"https://example.com/api/health","expect":[{"path":"date","op":"eq","value":"$today"},{"path":"sentCount","op":"gte","value":1}]}}' \\
  ${base}/api/v1/checkins
\`\`\`

Rules: \`eq\`, \`gte\`, \`lte\`, \`gt\`, \`lt\`, and \`exists\` (has a value: not missing, null, empty text or an empty list). Paths use dots, and \`items.length\` reads a list's length. List rules use \`*\` for each array level: \`share\`, \`max_age_hours\`, \`newest_within_hours\`, \`unique\`, and \`count\`.

For a public web page, send \`page\` instead of \`expect\`. Spooky reads the page every time the schedule fires. The simplest page check is an empty \`page\`. It passes when the page loads: a 200 over https, with no redirect:

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \\
  -d '{"name":"Home page","schedule":"*/15 * * * *","probe":{"url":"https://example.com/","page":{}}}' \\
  ${base}/api/v1/checkins
\`\`\`

Add rules to check more. It fails when the page does not answer 200, when any link whose text contains \`text\` does not start with \`hrefStartsWith\`, or when a link to a host in \`answer\` is missing or does not reply. Up to 5 link rules and 10 hosts.

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \\
  -d '{"name":"Homepage promises","project":"owner/repo","schedule":"*/5 * * * *","probe":{"url":"https://www.example.com/","page":{"links":[{"text":"Subscribe","hrefStartsWith":"https://example.substack.com"}],"answer":["app.example.com"]}}}' \\
  ${base}/api/v1/checkins
\`\`\`

For an RSS or Atom feed, send \`feed\` instead. Spooky reads the feed every time the schedule fires. It fails when the feed does not answer 200, has no dated items, when its newest item is older than \`newestWithinHours\`, or when it has fewer than the optional \`minItems\` items. Up to 8760 hours and 500 items.

\`\`\`bash
printf 'Authorization: Bearer %s\\n' "$SPOOKY_API_KEY" | curl -s -X POST -H @- -H "content-type: application/json" \\
  -d '{"name":"News feed","project":"owner/repo","schedule":"0 * * * *","probe":{"url":"https://www.example.com/feed.xml","feed":{"newestWithinHours":24,"minItems":5}}}' \\
  ${base}/api/v1/checkins
\`\`\`

For a video show, create a check-in with \`alertMode: "fixer_only"\` and a schedule that matches the show, then run \`show-check.mjs\` in the show's pipeline after each publish. It needs ffmpeg installed. It takes a local file or an https URL and fails the check-in on more than 1 second of black, more than 3 seconds of silence, or audio more than 200ms off the video, and says where. \`--max-black\`, \`--max-silence\` and \`--max-offset-ms\` move the limits. A failed show reaches the fixer, never a phone. GitHub replaces an existing secret with the same name, so replace one only after the person says yes.

${checkinSecretSaveBlock(base, '{"name":"Morning show","project":"owner/repo","schedule":"0 6 * * *","timeZone":"America/New_York","alertMode":"fixer_only"}', "SPOOKY_PING_MORNING_SHOW", "owner/repo")}

In the publish workflow, map \`SPOOKY_PING_URL\` to \`\${{ secrets.SPOOKY_PING_MORNING_SHOW }}\`, then run:

\`\`\`bash
curl -fsSO ${base}/show-check.mjs && node show-check.mjs <video> --ping "$SPOOKY_PING_URL"
\`\`\`

## Existing setup

1. Download the script (see step 4), then run \`sh "$HOME/.config/spooky/spooky.sh" status\`. If it answers, do not create another key and do not reconnect anything.
2. If a connection needs attention, send ${base}/app/settings and ask the human to follow its instructions.
3. If agent alerts, the fix job or the fixer are not on yet, offer steps 5 to 7.

## Things that need your human's own login

- Sign in to Vercel or GitHub to connect an account, and click consent or reconnect links.
- Act outside Spooky: cancel a plan, update a card, renew a domain, change DNS or approve a cost.
- Make or change host secrets and account credentials. Never ask for those values in chat.

## What this gives you

The same read API the web app uses: \`/api/v1/incidents\` (what is broken now, with the build log line that says why), \`/api/v1/checkins\` (scheduled jobs and whether they checked in), \`/api/v1/projects\`, \`/api/v1/projects/{owner}/{repo}\`, \`/api/v1/activity\`, \`/api/v1/spend\`, \`/api/v1/findings\`, \`/api/v1/expirations\` (known Vercel dates and domains with unknown dates), \`/api/v1/inventory\`, \`/api/v1/graph\`, \`/api/v1/connections\`. Expiration alerts go out at 30, 7 and 1 days before known dates; auto-renewing domains start at 7 days. Every number names where it came from. A write-scoped key can take and report one check finding through \`/api/v1/checks/next\` (or \`/api/v1/checks/{id}/take\` for the one your person handed you) and \`/api/v1/checks/{id}/report\`. Reports never mark a finding fixed. Its \`merges\` list holds pull requests your person let you merge: follow each one's rules, merge with your own GitHub login, or post the reason to \`/api/v1/checks/{id}/merge/decline\`. Spooky never merges.

Spend filters by repo and by address, repeatable: \`/api/v1/spend?project=owner/repo\` (or \`project=unlinked\`) and \`?inbox=address\`. The body lists every \`projects\` and \`inboxes\` value to pick from.
`;
  return body;
}

export function setupStartMarkdown(ref: string | null = null): string {
  const base = appUrl().replace(/\/$/, "");
  const full = setupMarkdown(ref);
  const boundary = full.indexOf("\n## Before you go further");
  const oldFooter = "\nStop here unless your human wants more. The full setup below signs in, saves a read-only key on this computer, downloads a script and adds a fix job. Offer it in one question, and start it only on a yes.";
  if (boundary === -1) throw new Error("setup Start boundary missing: ## Before you go further");
  if (!full.includes(oldFooter)) throw new Error("setup Start footer missing: Stop here unless your human wants more");
  const fullSetupUrl = `${base}/setup-full.md${ref !== null ? `?ref=${encodeURIComponent(ref)}` : ""}`;
  const start = full.slice(0, boundary).replaceAll(`${base}/setup-full.md`, fullSetupUrl).replace(oldFooter, "");
  return `${start}\n\nStop here unless your human wants more. The full setup (sign-in, a read-only key on this computer, a script, a fix job, MCP, existing-setup checks) is at ${fullSetupUrl}. Offer it in one question, and fetch it only on a yes.`;
}
