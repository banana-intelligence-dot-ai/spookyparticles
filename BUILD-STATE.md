# Spooky ENG build state

Written 2026-12-10 20:00 UTC; updated about 22:00 UTC, when CI came back. Read this first after a relaunch. Also read DECISIONS.md D47.

## Critical-support mode until Tue Dec 15 10:00 UTC (Nate, via the Spooky CEO)
Nate: "were at 90%, time to slow down and move toward critical support, not the ongoing builds".
- Merge only finished, green PRs, in the order below. No new builds and no new critic rounds. A PR that goes red stays draft until the reset, unless it fixes a live break.
- Fix live breaks only, with the smallest fix.
- The Dec 11 reads and enforce flips (B21b, B24, B22e) move to after the reset. Their logs keep collecting.
- The Dec 14 17:07 UTC pace check stays (a script read).
- No status messages, except for a break or one line when the 4 merges are done.
- The cap is raised to $25 and CI runs again; #126 was marked ready about 22:00 UTC.
- #126 at 3904e12: test and e2e are green. Guard is red by design ("Test guard workflow changed"); the Opus gate review PASSED at that SHA. Merging on the review waits for Nate's yes via the Spooky CEO. Don't push to #126 and don't merge anything behind it.

## Draft PRs: merge order once GitHub Actions run again
CI is blocked by the org's $10 Actions cap. Every check shows 0 steps, so nothing needs fixing. Nate is raising the cap to $25 for December himself (D47). Never touch billing.

| Order | PR | Head | What | Review |
|---|---|---|---|---|
| 1 | #126 ci-actions-minutes-cut | 3904e12 | Skip rules for e2e/tests; trust gates always run | Opus gate review PASS (round 2) |
| 2 | #123 b22f | 6271d49 | Claims wording names the fix workflow and the backup workflow | Opus PASS |
| 3 | #125 actions-billing-meter | 38229f9 | Agent Mac spend meter, 16/16 tests | Security PASS |
| 4 | #124 docs/watcher-rule-h14 | 8ae80ce | REVIEW.md watcher rule, roadmap #110/#111, D47, this file, llms.txt "fix production failures" line | Critic round 1 applied |

Rules for merging:
- Merge #126 first and nothing before it.
- Push nothing to these PRs between the cap raise and #126 merging, since the old CI would run in full.
- Mark a PR ready only right before its merge. The GitHub run on ready is the gate.
- After #126 merges, push the planted proof branch `ci-planted-proof`.
- After #125 merges, reinstall the meter from origin/master (never --allow-unmerged). Check that VERSION equals the master SHA and send it to the Spooky CEO.
- Then report the 7-day pace and PRs per day to the CEO.

## Minutes budget (December)
- 6,125 min are allowed at $25. 3,763 were used by Dec 10, which leaves about 2,360 for Dec 11 to 31: at most about 110 min a day, and about 7 PRs a day.
- The Agent Mac meter's env sets PAID_CAP_USD by month: 25 in Dec 2026, then 10 from Jan 1 automatically. It runs every 3 h at :21 UTC.
- Dec 14, about 17:07 UTC: if the 7-day pace is still above 110 a day, tell the CEO with PRs per day and which PRs to cut. Never ask for more money.

## Reads moved to after Dec 15 (were due Dec 11 UTC)
- 06:05 B21b: checkin.fallback_check audit rows through the read-only DB login. If no wouldRefuse is false, block on the Actions state only.
- 09:35 B24: test-guard skip-scan log. If there are no false alarms, flip TEST_GUARD_SKIP_SCAN to apply.
- About 11:30 B22e: claims check on master. If there are no new misses, flip CLAIMS_CHECK_MODE to enforce.

## Usage slowdown until Tue Dec 15 10:00 UTC
Claude weekly use was 76% on Dec 10.
- Builders are Sonnet or Haiku only.
- Taste and correctness critics get 1 round. Security reviews keep the rounds they need.
- No new pages or lanes.
- Past 80%, maintenance only.
- Waiting until after the reset: the H14 page, the product check, taste re-scoring, and the CMO's /let-your-agent-fix-production-errors/ page.

## Other
- The DayStart fallback has fired no real dispatch yet; the jobs reported on time.
- The onboarding alarm is 1 account that signed in only and is queued.
- Codex points this week: 0.
