/** Each answer is copied word for word from content/github-actions-spending-limit.md (a test checks it). */
export const FAQ: [string, string][] = [
  [
    "Why do my GitHub Actions jobs finish with 0 steps?",
    "The account used its included minutes and the spending limit blocks paid minutes, or a recent payment failed. Then GitHub does not start the job.",
  ],
  [
    "Where do I check GitHub Actions minutes used?",
    "Open your account or organization settings, then Billing & Licensing, then Usage.",
  ],
  [
    "How do I fix the GitHub Actions spending limit error?",
    "Raise the budget, or set one if none exists.",
  ],
  [
    "How do I get alerted when a scheduled job is blocked?",
    "A job blocked by billing never runs, so it never reports in. Add a check-in step at the end of the job. If no ping arrives within the grace period, Spooky alerts you and your coding agent.",
  ],
];
