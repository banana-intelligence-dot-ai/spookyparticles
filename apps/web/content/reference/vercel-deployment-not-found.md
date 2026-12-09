---
title: Vercel DEPLOYMENT_NOT_FOUND (404) fix
description: DEPLOYMENT_NOT_FOUND is a 404 from Vercel. Check the URL, that the deployment still exists, its logs, and your permissions.
published: 2026-11-26
checked: 2026-11-26
spooky: site
---

# Vercel DEPLOYMENT_NOT_FOUND: what the 404 means and what to check

DEPLOYMENT_NOT_FOUND is a 404 Not Found error that Vercel shows when a request asks for a deployment that does not exist. Start with the address you requested, then check that the deployment has not been deleted.

## Why does Vercel say DEPLOYMENT_NOT_FOUND?

Vercel's [DEPLOYMENT_NOT_FOUND page](https://vercel.com/docs/errors/DEPLOYMENT_NOT_FOUND) says the error occurs when a request is made for a deployment that does not exist. Two causes are named: the deployment ID or URL is wrong, or the deployment was deleted.

## How do I fix it?

Work through the checks on Vercel's page:

1. **Check the deployment URL.** Look for typos or a wrong path in the address you are using.
2. **Check that the deployment exists.** Open the project's deployments in the Vercel dashboard and confirm it has not been deleted.
3. **Read the deployment logs.** If the deployment is there, review its deployment logs for issues.
4. **Verify your permissions.** Make sure your account has access to the deployment.
5. **Ask the community.** Vercel links a community post on [debugging 404 errors](https://community.vercel.com/t/debugging-404-errors/437).

## What can I paste into my coding agent?

```text
My Vercel site returns 404 DEPLOYMENT_NOT_FOUND. Read https://vercel.com/docs/errors/DEPLOYMENT_NOT_FOUND and list which of its checks apply to this project: the deployment URL, whether the deployment still exists, deployment logs, permissions. Look only at files in this repo, for example a hard-coded deployment URL in config or scripts. Do not change any settings or redeploy. Tell me which checks I must do myself in the Vercel dashboard.
```

## Related

If only a custom domain fails, follow the [DNS record checks](/vercel-dns-error).

Other Vercel 404 and deployment pages: [Vercel 404 NOT_FOUND](/vercel-404-not-found), [Vercel 404 on refresh](/vercel-404-on-refresh) and [Vercel deployment paused](/vercel-deployment-paused). The [Vercel deployment errors](/vercel-deployment-errors) list covers other codes, [Automate fixes](/automate-fixes) explains the coding-agent workflow, and [VibeOps](/vibeops) covers keeping shipped apps running.
