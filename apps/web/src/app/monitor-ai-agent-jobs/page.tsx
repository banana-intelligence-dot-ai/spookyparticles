import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Monitor AI agent scheduled jobs";
const DESCRIPTION =
  "Add a Spooky check-in to an AI agent's scheduled job so a missed, failed, unfinished, or undersized run alerts you and your coding agent.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/monitor-ai-agent-jobs" },
};

const FAQ = [
  ["How do I know when an AI agent's scheduled job did not run?", "Give the job a Spooky check-in link to call after a successful run. If no check-in arrives by the expected time plus its grace period, Spooky alerts you by email and tells your coding agent."],
  ["How do I set it up?", "Create a job with POST /api/v1/checkins using periodMinutes and graceMinutes, or a cron schedule and timeZone. Add the returned ping curl line after the job's own success check, and send status=fail with a note on failure."],
  ["What else catches a job that starts and never finishes?", "Set maxRunMinutes and send status=start before the work begins. If no finishing ping arrives within the limit, Spooky catches the unfinished run."],
  ["Can a check-in catch a run that processed too few items?", "Yes. Set minCount and send count=N with the successful ping. Spooky flags a count below the minimum, while a missing count does not fail the run."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/monitor-ai-agent-jobs.md. Keep FAQ in step with it. */
export default function MonitorAiAgentJobsPage() {
  const md = readFileSync(path.join(process.cwd(), "content/monitor-ai-agent-jobs.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
