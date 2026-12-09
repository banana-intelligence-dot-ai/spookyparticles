/** Each answer is copied word for word from content/github-actions-schedule-not-running.md (a test checks it). */
export const FAQ: [string, string][] = [
  [
    "Why is my GitHub Actions schedule not running?",
    "A scheduled GitHub Actions workflow most often stops because GitHub disabled it after 60 days without activity in a public repository, or because GitHub delayed or dropped the run at a busy time such as the start of the hour. Add a check-in step so Spooky alerts you and your coding agent the next time a run is missed.",
  ],
  [
    "Why did my scheduled workflow stop after 60 days?",
    "In a public repository, GitHub disables scheduled workflows when there has been no repository activity for 60 days.",
  ],
  [
    "Why does my scheduled workflow run late?",
    "GitHub can delay scheduled runs at busy times, such as the start of every hour, and may drop some queued runs when load is high.",
  ],
  [
    "How do I get alerted when a scheduled workflow doesn't run?",
    "Add a check-in step at the end of the job that pings a Spooky check-in link. If no ping arrives within the grace period, Spooky alerts you and your coding agent.",
  ],
];
