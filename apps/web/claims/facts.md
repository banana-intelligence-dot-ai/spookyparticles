# Public facts about Spooky Particles

Each line is stated on the live site (homepage, llms.txt or an answer page). Public product facts.
claims/claims.txt maps each public sentence to a phrase that must appear in this file.

- Spooky Particles watches Vercel schedules and failed deploys, then alerts you when something breaks.
- When an app you shipped quietly stops, Spooky Particles tells your phone and gives your coding agent the evidence.
- When a deploy fails or a scheduled job misses, Spooky hands the failure to your own coding agent, which writes the fix as a pull request, and Spooky checks the fix went live.
- Spooky Particles is free with your own agent.
- Spooky works for apps on Vercel, or any URL.
- Set it up once. Spooky runs on its own.
- The homepage headline is Nothing you ship breaks quietly. That is the idea behind Spooky Particles.
- The header chip shows a live count of closed loops from loopClosed in /api/v1/public/fixes. It displays {n} fixes ({n} fix when the count is 1) and its accessible label starts with {n} fixes since ({n} fix since).
- Spooky never deletes anything in connected accounts and never changes your code itself. It never merges.
- Alerts reach your phone through an ntfy channel or by email. Email is the default.
- Fixes run as a GitHub workflow in your repo: connect Vercel and GitHub, then add one workflow per repo.
- The free test guard GitHub Action compares a pull request with the base branch and fails the check when the tests that judge it get weaker.
- Spooky's show-check.mjs checks a published video for black stretches, silence and audio offset and reports through a fixer_only check-in. With a check-in link, a failed video reaches your coding agent.
- A check-in can carry the job's number. A cap, a daily threshold or a milestone on that number can trigger an alert.
- A check-in can record pass and failure counts. Spooky alerts when more than 10% fail over 24 hours after at least 5 attempts, and each job can change both settings.
- Every request Spooky Particles sends carries the User-Agent SpookyParticles-Monitor/1.0 and the header X-Spooky-Monitor: 1, so you can leave it out of visit counts. Spooky checks sites its users ask it to watch.
- Spooky's push check says whether a commit is live in production and, given expected text, whether the page shows it, through REST or MCP.
- An agent claims a break with claim_break, so open_items shows who has it, and another agent can then leave that bug alone.
- Spooky tells Claude Code or Codex what broke at session start. Open problems arrive with the build log line or job note. After you connect Spooky, turn on agent alerts. Any agent can ask whats_broken or call /api/v1/incidents. For a failed deploy, Spooky passes the first error line of the build log to your coding agent.
- Spooky reads your Vercel project's cron list and watches each run where it can read the request history. For any other scheduled job, one check-in line tells Spooky the job ran. If a job stays silent past its grace period, Spooky alerts you by email and tells your coding agent.
- Any scheduled job, such as a GitHub Actions schedule, launchd job, plain cron job, pg_cron job, AI agent job or webhook handler, can ping a Spooky check-in. A missed ping alerts you and your coding agent. Count mode with a daily threshold catches a quiet handler.
- Outcome checks read a public JSON URL on a schedule and judge the answer, for example date is today and sentCount at least 1.
- A quiet window can be set before a demo or a call, and every agent and job that checks Spooky Particles holds heavy work until it ends.
- The releases page lists what changed in Spooky Particles, dated, newest first, one entry per shipped change a user can see. If it is on that page it is live.
- Spooky's setup.md lives at https://spookyparticles.com/setup.md. The person approves a sign-in code and clicks connection links, so the agent never holds an OAuth token, and the setup keeps the read key out of chat.
- Spooky checks your live Vercel site every 5 minutes. It alerts when the site stops answering or answers with an error, waits for two failed checks in a row, and tells you when the site answers normally again.
- Spooky Particles has an MCP server at spookyparticles.com/api/mcp with tools such as whats_broken, open_items and did_my_push_land.
- The Cronitor alternative page sets Spooky beside Cronitor and Healthchecks.io.
- Spooky alerts when a deploy fails or a cron job goes quiet, and again when it recovers. For runtime errors it tells the agent when server errors rise, only where it can read the project's request history.
- VibeOps is the work of keeping shipped apps running. Spooky Particles defines the term. Watch Vercel schedules and failed deploys, then ask your coding agent what broke. For a Vercel app, it starts with knowing when a schedule misses or a deploy fails.
- Spooky watches deploys and uptime out of the box, and cron jobs and server errors once it can read the Vercel request history or a check-in.

## Baseline, live on 2026-12-10

Statements the live site already makes, worded as on the site. New claims are not on this list.

- Spooky Particles is for people who deploy on Vercel.
- It is made by Banana Intelligence LLC at spookyparticles.com.
- Every fact names its source.
- An agent can try Spooky with no key at /api/v1/demo and MCP /api/mcp/demo, before asking its person to sign in.
- GET /api/v1/public/fixes returns real, anonymized data with no key: fixes Spooky confirmed across accounts that left the public feed on.
- Connect Vercel through its integration or with a pasted read token.
- Connect GitHub through the Spooky GitHub App.
- It reads repos, deploys and Actions runs; its one write permission starts workflows in repos where you add them: the fix workflow, and a backup workflow if you set one up.
- Guide at /automate-fixes.
- Coding agents: Read keys can look at account data.
- Write keys can change and remove Spooky records, including jobs, expirations, alert channels, findings and connections.
- Full control keys add key management, agent sign-in approval and account deletion.
- Every change is audited.
- The controls also have REST endpoints under /api/v1.
- Setup instructions are at /setup.md.
- The open skill is at /skill.md.
- Vercel deployment notifications: how to set up: choose web or email for deployment failures, use push, SMS, webhooks, or Spooky where each one fits
- Vercel Alerts: what they cover and how to set up: what Vercel Alerts watch, which plans include them, and how Spooky covers failed deploys and quiet cron jobs
- Check if a Vercel deployment is live: verify a deployment in the dashboard, from the CLI, or by checking a commit and expected text with Spooky
- Vercel uptime monitoring: get alerted when your site is down: what an outside check does, when Spooky alerts, why it waits for two failed checks
- Developer docs: Start here to set up Spooky and connect your coding agent.
- spooky-checkin on npm: Check in from a Vercel cron route or any job with one small package.
- MCP server: Connect your coding agent to Spooky over MCP.
- Expiry warnings: Read Vercel runtime and domain dates, and see when Spooky sends alerts.
- Every developer docs page above is also plain Markdown at its address plus .md, for example https://spookyparticles.com/docs/quickstart.md
- Contact: hello@spookyparticles.com
- Spooky Particles watches apps built with coding agents, on Vercel or at any URL, and tells the person and their coding agent when something stops: a failed deploy, a scheduled job that went quiet, a page that broke.
- Say project names as Spooky shows them.
- Spooky has no recordings.
- Every API answer is live and needs the person's Spooky key, except these keyless routes: GET /api/v1/demo, GET /api/v1/demo/confirm, GET /api/v1/demo/incidents, GET /api/v1/public/fixes, POST /api/v1/device/start, POST /api/v1/device/token, and POST /api/v1/checkins/unclaimed.
- The same actions are MCP tools at https://spookyparticles.com/api/mcp.
- A check Spooky runs itself (a job with a probe) has no ping link.
- An agent can make a check-in link before anyone signs in, with POST /api/v1/checkins/unclaimed. Spooky keeps the name, schedule and agent label it sends, its ping count and last ping, and nothing about its network. It sends no alert to anyone until a signed-in person claims it. An unclaimed link stops working 72 hours after it was made, and Spooky deletes it.
- Never call any other Spooky server address.
- go: when Spooky got something wrong or is missing a step, send private feedback with the MCP tool forum_post and kind: "feedback", or POST /api/v1/forum/posts.
- Every request Spooky sends to a site (uptime, page checks, sitemap checks, page reads) carries User-Agent: SpookyParticles-Monitor/1.0 (+https://spookyparticles.com/bot) and X-Spooky-Monitor: 1.
- Changes to Spooky: releases.
- Developer docs for Spooky Particles: quickstart, check-ins, alarm checks, the MCP server and the REST API.
- What Spooky Particles reads, keeps and never does with your data.
- Set up Vercel deployment failure notifications for web and email, then use push, SMS, webhooks, or Spooky where each one fits.
- Connect your coding agent to Spooky over MCP, and see which tools it gets.
- Read Vercel runtime and domain dates, and see when Spooky sends alerts.
- Keys, scopes, endpoints and the error shape for the Spooky API.

## Tied to the code (B22e)

Each line has a source in claims/claims.txt; claims-sources.test.ts checks the line against it.

- Each uncached request for one page of results recomputes up to 200 accounts.
- The MCP server at /api/mcp has thirty-five read tools. Write keys get forty-eight more. Full control keys get nine more.
- Spooky's watcher runs every 5 minutes.
- Spooky Particles enforces read-only access in code with GET requests and one read-only request history query.
- Responses may be cached for up to 6 minutes.
- Optional Gmail: a read-only inbox for bills and renewals, by request.

## Tied to the code (B22f, D44: factual correction to match code)

- Spooky Particles reads only, except starting the fix workflow and the backup workflow you set up. For a pasted Vercel token that is GET requests and one read-only request history query (the Vercel check above). The two named exceptions are the fix workflow, started in lib/pager.ts, and the backup workflow, started in lib/fallback.ts: each a POST to GitHub's workflow dispatch endpoint through your own GitHub installation. The proof asserts those two are the only modules that start a workflow in a user's repo; feedback goes to Spooky's own repo (MAKER_REPO).
- Fixes run as a GitHub workflow in your repo, so Spooky acts within the rules set in your repo: the workflow and branch rules you set up.
- By default, feedback goes to the private repo banana-intelligence-dot-ai/spooky-particles. That is the MAKER_REPO default in src/lib/forum/pr.ts, read from SPOOKY_MAKER_REPO when it is set, so the repo can be changed by configuration. The repo's visibility was read with `gh repo view` on 2026-12-10: PRIVATE. Nothing promises who can read a repo a deployment points it at.

## GitHub Actions spending limit page (H14, 2026-12-15)

- Our own CI hit the GitHub Actions spending limit on 2026-12-10. The failed jobs ended with 0 steps and this annotation: "The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings". Source: check-run annotations of the Tests run 48625326463 in banana-intelligence-dot-ai/spooky-particles.
- We cut our own Actions minutes: draft pull requests skip the test jobs, each pull request has one run because a newer push cancels the older run (PR #126, .github/workflows/tests.yml), the spend meter moved to our own machine (PR #125), and the old minutes workflow was removed (PR #129). DECISIONS.md D47 and REVIEW.md give the reason: a meter that runs on Actions stops when billing blocks Actions.
- A job blocked by billing never runs, so it never reports in. A missed check-in alerts you and your coding agent. A check-in alert reaches you by email and tells your coding agent.

## Outside sources (B22f)

Checked weekly by .github/workflows/claims-outside-sources.yml: the page is fetched and the quoted phrase must still be on it.

- Vercel access tokens have no read-only scope: each scope can read and write. (outside source: https://vercel.com/docs/accounts/access-tokens; checked: 2026-12-10; phrase: "The token can read and write")
- Vercel access tokens have no read-only scope: each scope can read and write. (outside source: https://vercel.com/docs/accounts/access-tokens; checked: 2026-12-10; phrase: "The token can only read and write")
- To set up, paste "Fetch and follow https://spookyparticles.com/setup.md" into Claude Code or Codex.
- After setup the agent asks Spooky what is broken (whats_broken), claims a break (claim_break) and writes the fix as a pull request.
- GitHub Actions: standard GitHub-hosted runners in public repositories are free. (outside source: https://docs.github.com/en/billing/concepts/product-billing/github-actions; checked: 2026-12-15; phrase: "The use of standard GitHub-hosted runners is free")
- GitHub Actions: with no valid payment method, usage is blocked once the included minutes are used. (outside source: https://docs.github.com/en/billing/concepts/product-billing/github-actions; checked: 2026-12-15; phrase: "usage is blocked once you consume the included compute usage")
- GitHub Actions: private repositories use the account's included minutes. (outside source: https://docs.github.com/en/billing/concepts/product-billing/github-actions; checked: 2026-12-15; phrase: "The calculated cost of eligible runner usage draws from your monthly included compute usage")
- GitHub billing: the account billing page is Billing & Licensing. (outside source: https://docs.github.com/en/billing/how-tos/products/view-productlicense-use; checked: 2026-12-15; phrase: "Click Billing & Licensing to display the billing and licensing overview")
- GitHub billing: usage is shown in the Usage view. (outside source: https://docs.github.com/en/billing/how-tos/products/view-productlicense-use; checked: 2026-12-15; phrase: "in the Usage or Metered usage view")
- GitHub billing: budgets are set under Budgets and alerts. (outside source: https://docs.github.com/en/billing/how-tos/set-up-budgets; checked: 2026-12-15; phrase: "Click Budgets and alerts")
