# Spooky Particles check-in Action

Tell [Spooky Particles](https://spookyparticles.com) that a scheduled GitHub Actions workflow ran. If a run is late, missing or failed, you and your coding agent hear about it.

One composite action with no dependencies. It runs `curl` on the runner. MIT licensed.

## Use it

1. Get a check-in link for the job. In Spooky, open Jobs and add a job, or ask your coding agent to set Spooky up with [setup.md](https://spookyparticles.com/setup.md).
2. Save the link under a name for this job, such as `SPOOKY_PING_NIGHTLY_BACKUP`. Use a different name for every job. Treat it like a password: anyone who has it can say your job ran. A secret already in use keeps its name.
3. Add the step at the end of the job:

```yaml
- name: Check in with Spooky
  if: success()
  uses: banana-intelligence-dot-ai/spookyparticles/packages/checkin-action@0e719b560e2bbc70563a66df55c586818685787a
  with:
    ping-url: ${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}
```

To report a failure too, add a second step:

```yaml
- name: Report a failed run to Spooky
  if: failure()
  uses: banana-intelligence-dot-ai/spookyparticles/packages/checkin-action@0e719b560e2bbc70563a66df55c586818685787a
  with:
    ping-url: ${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}
    status: fail
    note: nightly job failed
```

Pin the full commit sha, as above, not a branch.

## Inputs

| Input | Default | What it does |
|---|---|---|
| `ping-url` | required | The job's check-in link. Pass it from a secret. |
| `status` | `success` | `success` or `fail`. `fail` sends to the link's `/fail` ending. |
| `allow-empty` | `false` | By default an empty `ping-url` (for example a secret that is not set) fails the step with "Spooky check-in URL is empty: set the secret". Set `true` to skip quietly instead, such as on forks without the secret. |
| `note` | none | A short note kept with the run, up to 200 characters. Longer notes are cut. Never put a secret here. |

## What it does

- Sends one request with `curl -fsS --retry 3 --max-time 10`. With a note, it is a POST with the note as the body.
- Hands the link to `curl` through its standard input, so it is never on a command line. It never prints the link.
- Never fails your workflow because Spooky is unreachable or an input is wrong: it prints a warning and the job carries on. The one exception is an empty `ping-url`, which fails the step so a missing secret is not missed (set `allow-empty: true` to skip instead).

## No action at all

The same check-in as a plain step:

```yaml
- name: Check in with Spooky
  if: success()
  run: curl -fsS --retry 3 --max-time 10 "$SPOOKY_PING_URL"
  env:
    SPOOKY_PING_URL: ${{ secrets.SPOOKY_PING_NIGHTLY_BACKUP }}
```

## License

MIT
