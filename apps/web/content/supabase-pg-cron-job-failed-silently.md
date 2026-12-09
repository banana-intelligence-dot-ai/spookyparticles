# Supabase pg_cron job failed silently: get alerted

pg_cron records a failed run in cron.job_run_details, but nothing tells you. If you never look at that table, a failed or skipped run goes unnoticed. Wrap the job so it pings a Spooky check-in link after its SQL succeeds, and Spooky alerts you and your coding agent when a ping is missing.

## How do I get alerted when a pg_cron job fails?

Wrap the job in a DO block that ends with a call to your Spooky check-in link. The ping runs after the job's SQL succeeds. If a run fails or is skipped, no ping arrives within the grace period, and Spooky alerts you and your coding agent.

{{SNIPPET}}

The call uses pg_net's `net.http_get`. Turn on the pg_net extension under Database, Extensions. Replace the `delete` with your own job SQL, and put your real check-in link in the `vault.create_secret` line. Run that line once, then remove it from your saved SQL.

- **Success:** the SQL finishes, then the ping goes out.
- **Error:** the error stops the block before the ping, so pg_cron records the failed run and no ping is sent.
- **Skipped or never started:** nothing runs, so no ping arrives.

Tested on Postgres 18 with pg_cron and net.http_get stubbed: the run that succeeded called it once, the run that failed never called it and showed as failed in cron.job_run_details.

## Keep the link out of cron.job

Treat the check-in link like a password: anyone who has it can say your job ran. The snippet stores it in [Vault](https://supabase.com/docs/guides/database/vault) with `vault.create_secret` and reads it back from the `vault.decrypted_secrets` view when the job runs, so the link is not written in plain text in `cron.job`.

## Does Spooky read my Supabase database?

No. Spooky never connects to your database. It receives the ping your job sends and nothing else.

## How do I get a check-in link?

Paste this into your coding agent:

```
Fetch and follow https://spookyparticles.com/setup.md?ref=pgcron
```

Your agent sets up Spooky and creates the check-in for the job. You approve its access on screen. Or [sign up](/?ref=pgcron) and add the job under Jobs. The [check-ins guide](/docs/check-ins?ref=pgcron) has every option.

Free with your own agent.
