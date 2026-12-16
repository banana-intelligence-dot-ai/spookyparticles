A demo Vercel project with two daily crons (`/api/cron/a` at 09:00 UTC, `/api/cron/b` at 15:00 UTC) so an install of Spooky has exactly 2 jobs to watch.
It is not part of the workspaces or the main build: from this folder run `vercel deploy --prod`, then install Spooky on that project.
Nothing here has dependencies, secrets or state; each endpoint answers 200 "ok".
