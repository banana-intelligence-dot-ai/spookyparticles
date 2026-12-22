# GitHub Actions jobs not starting: spending limit

GitHub skipped the job because of your Actions spending limit or a failed payment. The run shows 0 steps and this annotation:

> The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings

## Why does it happen?

The account used its included minutes and the spending limit blocks paid minutes, or a recent payment failed. Then GitHub does not start the job. Standard GitHub-hosted runners in public repositories are free. Private repositories use minutes. Source: [billing for GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## Where do I check minutes used?

Open your account or organization settings, then Billing & Licensing, then Usage.

## How do I fix it?

1. Open Billing & Licensing, then Budgets and alerts. Raise the budget, or set one if none exists.
2. Check that a valid payment method is on file. Without one, GitHub blocks usage once included minutes run out.
3. Re-run the failed jobs. Cut minutes so the budget lasts.

## How we cut ours

Our own CI hit this on Dec 10. We changed:

- Draft pull requests skip the test jobs. They run when the pull request is ready for review.
- Each pull request has one run. A new push cancels the older run.
- Our spend meter moved to our own machine. A meter that runs on Actions stops when billing blocks Actions.
- We removed the old minutes workflow once the new meter replaced it.

## How do I get alerted when a scheduled job is blocked?

A job blocked by billing never runs, so it never reports in. Add a check-in step at the end of the job. If no ping arrives within the grace period, Spooky alerts you and your coding agent.

Save this job's check-in link as a repository secret such as `SPOOKY_PING_NIGHTLY_BACKUP`. Use a different name for every job. A secret already in use keeps its name.

## How do I get a check-in link?

Paste this into your coding agent:

```
Fetch and follow https://spookyparticles.com/setup.md?ref=h2
```

Your agent sets up Spooky, creates the check-in for the workflow, and can save its link under a job-specific repository secret such as `SPOOKY_PING_NIGHTLY_BACKUP`. You approve its access on screen. Or [sign up](/?ref=h2) and add the job under Jobs.

Free with your own agent.
