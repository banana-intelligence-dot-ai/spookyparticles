# How do I automatically check a generated video for black frames, silence or out-of-sync audio?

Run Spooky's `show-check.mjs` after each publish and give it a check-in link so a failed video reaches your coding agent.

## What does the video check measure?

The script takes an existing local video file or an HTTPS video URL. It needs Node 18 or later, plus `ffmpeg` and `ffprobe` on the path. It uses `ffprobe` to read audio and video stream timing, then `ffmpeg` to detect black stretches and silence. It fails if either stream is missing or if audio sync cannot be measured from both stream durations.

The default limits are more than 1 second of black, more than 3 seconds of silence, or more than 200 milliseconds of audio offset. The offset is the larger of the difference between stream start times and the difference between stream durations. The command prints one JSON line with `ok`, `note`, and `input`. A failed note names the problem and, for black or silence, where it begins.

## How do I connect it to a Spooky check-in?

Create a scheduled check-in for the show with `alertMode` set to `fixer_only`. Use one secret name per job. GitHub replaces an existing secret with the same name, so replace one only after the person says yes.

```bash
NAME=SPOOKY_PING_MORNING_SHOW
REPO=owner/repo
save_spooky_checkin() {
  local names answer error url
  command -v jq >/dev/null 2>&1 || { printf 'jq is required; nothing was created.\n' >&2; return 1; }
  command -v gh >/dev/null 2>&1 || { printf 'GitHub CLI is required; nothing was created.\n' >&2; return 1; }
  names="$(gh secret list -R "$REPO" --json name 2>/dev/null)" || { printf 'GitHub login or repository check failed; nothing was created.\n' >&2; return 1; }
  if ! printf '%s' "$names" | jq -es --arg name "$NAME" 'length == 1 and (.[0] | type == "array" and all(.[]; (.name | ascii_upcase) != ($name | ascii_upcase)))' >/dev/null 2>&1; then
    printf 'Secret %s already exists, or the list could not be read; nothing was changed.\n' "$NAME" >&2
    return 1
  fi
  answer="$(printf 'Authorization: Bearer %s\n' "${SPOOKY_API_KEY:-}" | curl -sS -X POST -H @- -H 'content-type: application/json' -d '{"name":"Morning show","project":"owner/repo","schedule":"0 6 * * *","timeZone":"America/New_York","alertMode":"fixer_only"}' https://spookyparticles.com/api/v1/checkins)" || { printf 'Spooky did not create the job; nothing was saved.\n' >&2; return 1; }
  url="$(printf '%s' "$answer" | jq -er '.job.pingUrl | select(type == "string" and test("\\Ahttps://spookyparticles\\.com/api/ping/[A-Za-z0-9_-]{24}\\z"))' 2>/dev/null)" && [ -n "$url" ] || {
    error="$(printf '%s' "$answer" | jq -r 'if (.error? | type) == "string" then .error elif (.error?.message? | type) == "string" then .error.message else empty end' 2>/dev/null)" || error=
    [ -z "$error" ] && printf 'Spooky did not return a valid check-in link; nothing was saved.\n' >&2 || printf 'Spooky refused the job: %s\n' "$error" >&2
    return 1
  }
  if printf '%s' "$url" | gh secret set "$NAME" -R "$REPO"; then
    unset url
    printf 'saved %s\n' "$NAME"
  else
    unset url
    printf 'The job exists, but GitHub did not save the secret. Copy its link from the Schedules page at https://spookyparticles.com/app/jobs; do not create it again.\n' >&2
    return 1
  fi
}
save_spooky_checkin
```

Map the secret to `SPOOKY_PING_URL: ${{ secrets.SPOOKY_PING_MORNING_SHOW }}` in the publish pipeline. Do not print the link. A secret already in use keeps its name. The [quickstart](/docs/quickstart) explains agent access; the [check-ins guide](/docs/check-ins) covers scheduled jobs.

## What command runs after publication?

Put the script in the pipeline and pass the video path or HTTPS URL. This command uses the script served by Spooky; in a pipeline, obtain it before this step and run:

```bash
node show-check.mjs video.mp4 --ping "$SPOOKY_PING_URL"
```

The script posts `ok` or `fail` and a short note to the check-in. It exits `0` when the video passes, `1` when the video fails, and `2` for a usage or tool error. If a ping does not land, it exits `2` whatever the video verdict. It never prints the ping link.

## Can I change the limits and alert route?

Use `--max-black`, `--max-silence`, and `--max-offset-ms` with nonnegative numbers. For example, `--max-silence 5` permits up to five seconds of silence. `fixer_only` keeps this check-in's alerts, recoveries, and escalations out of person channels and the daily digest while the agent inbox and GitHub fix dispatch remain available. A failed show then waits in the agent inbox, which your coding agent reads at the start of a session. If the show's repo has Spooky's fix workflow and a matching GitHub responder, with the GitHub pager on, Spooky can also send it there, unless an agent has already claimed it or earlier fix rounds failed.

Spooky checks the finished file. It does not make, publish or repair the video; your agent or pipeline does that.

[Return to Spooky Particles](/?ct=seo-spooky-ai-video-quality-check)
