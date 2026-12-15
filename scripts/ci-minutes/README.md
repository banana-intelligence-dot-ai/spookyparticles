# CI minutes

- `estimate.sh`, `test.sh`: the older per-repo meter. Its Actions workflow was removed on Dec 15, 2026: it ran on the Actions it measured, budgeted 3,000 minutes instead of the org money cap, and kept a retired check-in alarming. The Agent Mac meter replaces it.
- `billing-meter.py`: the Actions spend meter. It runs on the Agent Mac, not on Actions, so it still works when the org hits its Actions cap. It is the source of truth.

## What it checks

It reads the org's billing usage for this and the previous month (`gh api /organizations/banana-intelligence-dot-ai/settings/billing/usage?year=Y&month=M`), keeps `product == "actions"`, and fails with one plain note when:

- net spend is at or above `WARN_PERCENT` (80) of `PAID_CAP_USD` (10);
- the month-end projection exceeds the included minutes (`INCLUDED_MIN`, 3000) plus what the cap buys at `PRICE_PER_MIN_USD` (0.008). Pace is the mean of the last 3 complete UTC days, never today's partial day, across the month boundary;
- today or yesterday is at least 2x the mean of the 7 complete days before it (across the month boundary), with a floor of 100 minutes.

Otherwise it is OK, with a note like `1,234 min, $0.00 of $10, pace 80/day`.

Tests: `python3 -I scripts/ci-minutes/billing-meter.test.py`

## Install on the Agent Mac

launchd runs only the copies in `~/SpookyMeter/bin` (mode 700, sha in `VERSION`). Nothing is pulled or reset at run time, so repo code never runs with the gh token in reach until someone installs it.

1. `mkdir -p ~/SpookyMeter && install -m 600 /dev/null ~/SpookyMeter/env`
2. Create a Spooky check-in for the job (period 180 minutes,) and append its link to `~/SpookyMeter/env` as `SPOOKY_PING_ACTIONS_BILLING`. Never print the link.
3. Optional settings in the env file: `PAID_CAP_USD=10`, `WARN_PERCENT=80`, `INCLUDED_MIN=3000`, `PRICE_PER_MIN_USD=0.008`. The run script refuses to run unless the env file is mode 600.
4. Sparse clone, used only to install: `git clone --filter=blob:none --sparse https://github.com/banana-intelligence-dot-ai/spooky-particles ~/SpookyMeter/repo && git -C ~/SpookyMeter/repo sparse-checkout set scripts/ci-minutes`
5. Install a commit on master: `bash ~/SpookyMeter/repo/scripts/ci-minutes/install-meter.sh <sha>`. It refuses a sha that is not an ancestor of origin/master. Before merge, once, by hand: fetch the PR branch into the clone, then `install-meter.sh --allow-unmerged <sha>` (prints a warning). Re-install from master after merge.
6. `sed "s#__HOME__#$HOME#g" scripts/ci-minutes/com.spookyparticles.actions-meter.plist > ~/Library/LaunchAgents/com.spookyparticles.actions-meter.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.spookyparticles.actions-meter.plist`
7. Run once: `launchctl kickstart -k gui/$(id -u)/com.spookyparticles.actions-meter`, then read `~/SpookyMeter/meter.log`.

Each run pings success or fail with the note. The log never holds the link. A run that cannot start (env mode wrong) logs the reason and exits non-zero without a ping; the missed check-in raises the alert.
