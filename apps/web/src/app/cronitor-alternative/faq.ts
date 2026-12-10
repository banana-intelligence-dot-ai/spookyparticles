/** Each answer is copied word for word from content/cronitor-alternative.md (page.test.ts parses the markdown and compares). */
export const FAQ: [string, string][] = [
  [
    "Is Spooky a Cronitor alternative?",
    "Spooky is an alternative for Vercel cron jobs and GitHub Actions schedules. It tells your coding agent what broke and checks the fix went live.",
  ],
  [
    "Is Spooky a Healthchecks.io alternative?",
    "Spooky alerts when a check-in goes quiet past its grace period, like a ping monitor. It also tells your coding agent what broke and checks the fix went live, for Vercel cron jobs and GitHub Actions schedules.",
  ],
  ["What does Spooky cost?", "Free with your own agent."],
];

export const CANONICAL = "https://spookyparticles.com/cronitor-alternative";
export const TITLE = "Cronitor alternative for Vercel cron jobs";
export const DESCRIPTION =
  "Cronitor and Healthchecks.io alternative for Vercel cron jobs: Spooky hands the break to your agent and checks the fix went live. Free with your own agent.";

export function faqJsonLd(faq: [string, string][] = FAQ) {
  return [
    {
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: faq.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
    },
  ];
}
