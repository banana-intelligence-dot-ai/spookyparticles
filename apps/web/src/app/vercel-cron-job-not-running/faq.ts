/** Each answer is copied word for word from content/vercel-cron-job-not-running.md (a test checks it). */
export const FAQ: [string, string][] = [
  [
    "Why is my Vercel cron job not running?",
    "A Vercel cron job that doesn't run is most often on a preview deployment, held back by the plan's limits, or turned away by its own route with a 401 because CRON_SECRET doesn't match. Add one check-in line to the route so Spooky alerts you and your coding agent the next time a run is missed.",
  ],
  ["Do Vercel cron jobs run on preview deployments?", "Cron jobs run on production deployments, not previews."],
  ["What time zone do Vercel cron jobs use?", "Vercel cron jobs run in UTC."],
  [
    "How do I get alerted when a Vercel cron job doesn't run?",
    "Add one line at the end of the cron route that fetches a Spooky check-in link. If the run doesn't ping within its grace period, Spooky alerts you and your coding agent.",
  ],
];
