# Spooky Particles test guard

A free GitHub Action that fails a pull request when it weakens the tests that judge it. It compares the PR's test files, coverage thresholds and CI test steps with the base branch, with local `git diff` and nothing else. No network calls, no token, no telemetry: nothing is sent to Spooky or anyone else.

[Spooky Particles](https://spookyparticles.com/?ref=testguard) watches your scheduled jobs and deploys. This Action is a free piece that works without an account. MIT licensed.

## What it catches

1. A deleted test file (`*.test.*`, `*.spec.*`, `test_*.py`, `*_test.go`, `test/`, `tests/`).
2. Fewer test cases in a file (`it(`, `test(`, `def test_`, `func Test`). A rename that keeps the same cases passes.
3. A new `.skip`, `.only`, `xit`, `xdescribe`, `it.todo`, `@pytest.mark.skip` or `t.Skip`. In JS and TS files, text that appears only inside a string, template text, JSX text, regex literal or comment is quoted, not a call. The file is parsed once with the vendored @babel/parser (`vendor/babel-parser`); if it does not parse, the 10 s budget is spent, or a real skip call touches the line, the finding counts. The action sets `TEST_GUARD_SKIP_SCAN=apply`, so such lines are not counted. Run `guard.mjs` with the variable unset (log mode) to see them reported with an "ignored after rollout" note. Real calls always fire, even in a file that also quotes one.
4. A lowered coverage threshold: vitest or jest config, `.nycrc`, `fail_under`, `--cov-fail-under`.
5. A CI test step removed, or a job or step that runs tests newly set to `continue-on-error: true`, in `.github/workflows/*.yml`. Workflow files are parsed as YAML.

Each finding is an annotation on the file and line, and a table in the job summary. It does not judge test quality and it does not comment on the PR.

## Install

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
      - uses: banana-intelligence-dot-ai/spookyparticles/packages/test-guard@128f02d63c08499ae64b1330604f836b9dff2172
```

Pin the full commit sha, not a branch. `fetch-depth: 0` is needed so the base and head commits are both present. Use `pull_request`, never `pull_request_target`. The runner needs Node 20 or newer, which `ubuntu-latest` has.

Want a trial week? Add `continue-on-error: true` to the job for a week, read the findings, then remove it.

Not on Spooky yet? [Set it up with your agent](https://spookyparticles.com/setup.md?ref=testguard).

## Accept a change on purpose

Add one line to the PR description:

```
test-guard: allow the module moved to another repo
```

The check passes, the findings stay listed as warnings, and the reason shows in the job summary. The reason is cut to 200 characters and control characters are removed. The PR description is read from the event file with a JSON parser. It is never put in a shell command.

## Safety

- `contents: read` is enough. The Action never writes to the repo.
- File paths go to `git` as literal pathspecs, never through a shell. The PR body is read for the allow line and nothing else.
- The workflow parser is bundled in `vendor/yaml` (ISC license), so nothing is installed at run time.

## Limits

- A PR can change the workflow that runs this guard, including turning it off: it can point `uses:` somewhere else or add `if: false`, and a skipped job passes a required check. The guard flags edits to its own step, but treat that as a signal, not a lock. Review workflow changes yourself.

- It runs on GitHub Actions. Other CI hosts are not supported.
- Counts are by pattern, not by running the tests. Test files in other languages are checked for deletion when their path matches the test globs.
