# GitHub Actions schedule not running: causes and how to get alerted

A scheduled GitHub Actions workflow most often stops because GitHub disabled it after 60 days without activity in a public repository, or because GitHub delayed or dropped the run at a busy time such as the start of the hour. Add a check-in step so Spooky alerts you and your coding agent the next time a run is missed.

## Why is my GitHub Actions schedule not running?

These come from GitHub's docs on the [schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule). The most common are at the top.

1. **GitHub disabled it after 60 days.** In a public repository, GitHub disables scheduled workflows when there has been no repository activity for 60 days. Check the Actions tab for a disabled workflow, then enable it there or run `gh workflow enable <workflow>`. Source: [disabling and enabling a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/disable-and-enable-workflows).
2. **It ran late or was dropped at a busy time.** GitHub can delay scheduled runs at busy times, such as the start of every hour, and may drop some queued runs when load is high. Check the run times against the schedule. Move the cron off minute 0, for example `17 3 * * *`. Source: [schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
3. **The file isn't on the default branch.** A schedule runs from the latest commit on the default branch, and the workflow file must be there. Check that the file is merged to the default branch, not left on a feature branch. Source: [schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
4. **The time is in UTC.** Scheduled workflows run in UTC unless you set a time zone. A schedule of `0 9 * * *` runs at 9:00 UTC. Check by converting the expression to your time zone. Source: [schedule event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
5. **The workflow file has an error.** A YAML error, or a `schedule` that isn't under `on:`, means the workflow never runs. The shortest interval is once every 5 minutes. Check the Actions tab for an error on the workflow, and quote the cron string. Source: [workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax).
6. **It's a fork.** When a public repository is forked, scheduled workflows are disabled by default. Check the fork's Actions tab and enable the workflow there. Source: [disabling and enabling a workflow](https://docs.github.com/en/actions/managing-workflow-runs-and-deployments/managing-workflow-runs/disabling-and-enabling-a-workflow).

## How do I get alerted when a scheduled workflow doesn't run?

Add a check-in step at the end of the job that pings a Spooky check-in link. If no ping arrives within the grace period, Spooky alerts you and your coding agent.

Use the free check-in Action. Save this job's link as `SPOOKY_PING_NIGHTLY_BACKUP`. Use a different name for every job:

```yaml
- name: Check in with Spooky
  if: success()
  uses: banana-intelligence-dot-ai/spookyparticles/packages/checkin-action@<full-commit-sha>
  with:
    ping-url: ${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}
```

Pin the full commit sha listed in the [Action's README](https://github.com/banana-intelligence-dot-ai/spookyparticles/tree/main/packages/checkin-action). The Action is MIT licensed and has no dependencies. It passes the link to curl without putting it on a command line, and a failed ping is a warning, never a failed workflow. Add `status: fail` in a step with `if: failure()` to report a failed run.

Or use plain curl as the last step:

```yaml
- name: Check in with Spooky
  if: success()
  run: curl -fsS --retry 3 --max-time 10 "$SPOOKY_PING_URL"
  env:
    SPOOKY_PING_URL: ${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}
```

Never put the link in the workflow file. Treat it like a password: anyone who has it can say your job ran. A secret already in use keeps its name.

The step runs after the work succeeds. If an earlier step fails, or the schedule never fires, no ping arrives. When a job that has checked in goes quiet past its grace period, or reports a failure, Spooky marks it down. You hear by email or phone push, and your coding agent hears too. You hear again when it recovers. A new job that has never checked in is shown as waiting and sends no missed run alert. The [check-ins guide](/docs/check-ins?ref=h2) has every option.

## How do I get a check-in link?

Paste this into your coding agent:

```
Fetch and follow https://spookyparticles.com/setup.md?ref=h2
```

Your agent sets up Spooky, creates the check-in for the workflow, and can save its link under a job-specific repository secret such as `SPOOKY_PING_NIGHTLY_BACKUP`. You approve its access on screen. Or [sign up](/?ref=h2) and add the job under Jobs.

Free with your own agent.
