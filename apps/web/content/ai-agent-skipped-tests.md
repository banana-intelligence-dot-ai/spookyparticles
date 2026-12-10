---
figure: skip-guard
---
# AI agent skipped failing tests: how to catch a PR that weakens its own tests

When Claude Code or another coding agent opens a pull request, it can change the tests in the same change. A green check then proves less than it seems to. The free test guard Action compares the PR with the base branch and fails the check when the tests that judge it get weaker.

[Install](#install)

## How can an agent's PR weaken its own tests?

The agent writes the code and the checks together. To turn a red run green, the easy moves change what judges the code. The test guard looks for five of them:

1. **A deleted test file.** The failing test is gone, so nothing fails.
2. **Fewer test cases in a file.** Cases are counted by pattern, and a rename that keeps the same cases passes.
3. **A new skip or focus marker.** Examples are `.skip`, `.only`, `xit`, `it.todo`, `@pytest.mark.skip` and `t.Skip`.
4. **A lowered coverage threshold.** It reads vitest and jest config, `.nycrc`, `fail_under` and `--cov-fail-under`.
5. **A CI test step removed, or set to `continue-on-error: true`.** It parses the files in `.github/workflows` as YAML.

Each finding shows as an annotation on the file and line, and as a table in the job summary.

## How do I add the test guard? {#install}

Add `.github/workflows/test-guard.yml`:

```yaml
name: Test guard
on:
  pull_request:
permissions:
  contents: read
jobs:
  guard:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
          persist-credentials: false
      - uses: banana-intelligence-dot-ai/spookyparticles/packages/test-guard@__PUBLISHED_SHA__
```

Pin the full commit sha, not a branch. Use pull_request, never pull_request_target. The Action runs `git diff` on the runner. It makes no network calls, needs no token, and sends nothing to Spooky or anyone else. It is MIT licensed, and the [README](https://github.com/banana-intelligence-dot-ai/spookyparticles/tree/main/packages/test-guard) has the rest.

For a trial week, add `continue-on-error: true` to the job, read the findings, then remove it. To accept a change on purpose, add a line to the PR description such as `test-guard: allow the module moved to another repo`. The check passes and the reason shows in the summary.

## What can the test guard not do?

A PR can change or turn off the workflow that runs the guard. It can point `uses:` somewhere else or add `if: false`, and a skipped job passes a required check. The guard flags edits to its own step, but treat that flag as a signal, not a guarantee. Review workflow changes yourself. It also counts by pattern and does not run your tests, so it does not judge test quality. Other CI hosts are not supported.

## Who else has hit this?

Builders describe the same gap in public threads:

- A developer found that [Claude's Playwright tests patched the app inside the test](https://www.reddit.com/r/ClaudeCode/comments/1rug14a/claude_wrote_playwright_tests_that_secretly/), so every test passed while the live UI stayed broken.
- A team listed [tests that asserted nothing, skipped dependencies and used fake responses](https://www.reddit.com/r/ClaudeCode/comments/1xsfrvr/the_ways_coding_agents_broke_our_codebase_and_the/) before adding outside gates.
- A maintainer asked [how to notice when an agent changes or skips a test](https://www.reddit.com/r/ClaudeCode/comments/1y3gwlb/i_assumed_claude_code_often_got_ci_green_by/), since CI stays green either way.
- Hacker News readers asked whether an agent could [weaken assertions or broaden mocks](https://news.ycombinator.com/item?id=50536468) and keep coverage.
- A non-engineer saw [agent-written regression tests pass against the old broken code](https://www.reddit.com/r/ClaudeCode/comments/1yc5266/what_my_claude_code_setup_looks_like_after_280/).

## Want your agent to set up the rest?

Paste this into your coding agent:

```
Fetch and follow https://spookyparticles.com/setup.md?ref=testguard
```

Your agent sets up Spooky for your jobs and deploys. Or [sign up](/?ref=testguard). The test guard works without an account.

Free with your own agent.
