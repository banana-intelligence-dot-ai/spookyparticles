---
title: Vercel build fails on TypeScript errors
description: In Next.js, ignoreBuildErrors lets a Vercel build pass with type errors, but it skips type checking. Fix the errors when you can.
published: 2026-11-26
checked: 2026-11-26
spooky: no
---

# Vercel build fails on TypeScript errors: can I ignore them?

In Next.js you can set `typescript.ignoreBuildErrors` to `true` in next.config.js so a build passes with type errors. It skips the type check entirely, so the errors are still there and can break your app. Fix the error when you can.

## How do I ignore TypeScript errors in a Next.js build on Vercel?

The [Next.js typescript option page](https://nextjs.org/docs/app/api-reference/config/next-config-js/typescript) says `next build` fails when TypeScript errors are present. Setting `ignoreBuildErrors: true` lets the production build complete anyway. That page calls it dangerous and says it does not suppress errors, it bypasses the check. If you turn it on, run type checks somewhere else in your build or deploy process.

```js
// next.config.js
module.exports = {
  typescript: {
    ignoreBuildErrors: true,
  },
}
```

## Should I ignore them?

Usually not. A type error is often a real bug, such as a value that can be missing. With the check skipped, that bug ships. Open the failed build's log in the Vercel dashboard, find the file and line of the first error, and fix that. Use the ignore setting only to get past a blocker for a short time, and keep a type check running in CI.

## What can I paste into my coding agent?

```text
My Vercel build fails with TypeScript errors in a Next.js app. Run the project's type check (for example npx tsc --noEmit) and list the errors with file and line. Fix the cause of each one in the code. Do not set typescript.ignoreBuildErrors to true in next.config.js, and do not add @ts-ignore comments. If an error needs a decision from me, ask first.
```

## Related

Other build problems: [Vercel build failed](/vercel-build-failed) and [Vercel deployment errors](/vercel-deployment-errors). [Automate fixes](/automate-fixes) explains the coding-agent workflow, and [VibeOps](/vibeops) covers keeping shipped apps running.
