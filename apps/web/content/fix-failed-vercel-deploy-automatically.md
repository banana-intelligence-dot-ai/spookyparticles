# Automatically fix a failed Vercel deploy

To automatically fix a failed Vercel deploy, give the build error line to your coding agent, let it make the smallest valid fix, then verify the next deploy. If you can see the error line yourself, fixing it by hand is fine.

## How do I auto fix Vercel build errors?

Start with the error, not the last line that only says the build stopped. Read [why a Vercel deployment failed](/vercel-deployment-failed) and [common Vercel build failure causes](/vercel-build-failed). Find the first useful error line, reproduce the build when you can, and make the smallest change that corrects the cause.

When a Vercel deploy fails, Spooky passes the build log line to your coding agent; the agent fixes it and pushes, and Spooky's push check (`did_my_push_land`) says whether the new deploy went live and the page shows the change.

Spooky never changes code itself. Your own agent writes the fix in your repo under your rules. This flow is for failed builds, not runtime 500 errors.

After the fix push, [check whether the Vercel deploy is live](/check-vercel-deploy-is-live). See [automate fixes](/automate-fixes) for the wider agent flow. Use the [quickstart](/docs/quickstart) to connect Spooky. [VibeOps](/vibeops) explains the broader practice.

## When is automation useful?

If you are at your computer and can read the error, a manual fix is often fastest. Automation helps when deploys fail while you are away. Your agent can receive the build error, work inside the same repository rules, push the correction, and check the result.

## Copy this prompt into your agent

```text
Connect Spooky by following https://spookyparticles.com/setup.md. For each failed Vercel build, use the error line to make and push the smallest valid fix under this repo's rules. After each fix push, call did_my_push_land and report whether the new deploy went live and the page shows the change.
```

## Can Spooky automatically fix a failed Vercel deploy?

Spooky passes the build log line to your coding agent. The agent fixes it and pushes under your repo rules. Spooky's `did_my_push_land` check then says whether the new deploy went live and the page shows the change.

## Does Spooky change my code?

No. Spooky never changes code itself. Your own coding agent writes the fix in your repo under your rules.

## Should I fix a Vercel build error by hand?

Yes. If you can see the error line yourself, fixing it by hand is fine. Automation helps when deploys fail while you are away.

[Return to Spooky Particles](/?ct=seo-spooky-fix-failed-vercel-deploy-automatically)
