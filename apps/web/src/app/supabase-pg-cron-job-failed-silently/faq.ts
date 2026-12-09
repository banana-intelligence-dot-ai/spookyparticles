/** Each answer is copied word for word from content/supabase-pg-cron-job-failed-silently.md (a test checks it). */
export const FAQ: [string, string][] = [
  [
    "Why did my Supabase pg_cron job fail silently?",
    "pg_cron records a failed run in cron.job_run_details, but nothing tells you. If you never look at that table, a failed or skipped run goes unnoticed.",
  ],
  [
    "How do I get alerted when a pg_cron job fails?",
    "Wrap the job in a DO block that ends with a call to your Spooky check-in link. The ping runs after the job's SQL succeeds. If a run fails or is skipped, no ping arrives within the grace period, and Spooky alerts you and your coding agent.",
  ],
  [
    "Does Spooky read my Supabase database?",
    "No. Spooky never connects to your database. It receives the ping your job sends and nothing else.",
  ],
];
