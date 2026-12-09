import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Auto fix a failed cron job on Vercel";
const DESCRIPTION =
  "Learn how to automatically fix a failed cron job on Vercel by correcting the cause, using a coding agent, and waiting for the next run or a redeploy.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/fix-failed-cron-job-automatically" },
};

const FAQ = [
  ["Can Spooky restart a failed cron job automatically?", "No. Spooky does not restart jobs or change code. It alerts you and tells your coding agent which job stopped and when. With the optional fix job on, your own agent writes the fix under your repo rules, then asks Spooky to confirm it."],
  ["How do I auto restart a failed cron job?", "Do not treat a restart as the fix. Identify and correct the cause. Then let the next scheduled run execute the corrected job, or redeploy when the fix requires it."],
  ["What should I do after a one-off cron failure?", "If the cause is known, fix the cause. Then watch the next scheduled run. Change code or configuration only when that is what caused the failure."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/fix-failed-cron-job-automatically.md. Keep FAQ in step with it. */
export default function FixFailedCronJobAutomaticallyPage() {
  const md = readFileSync(path.join(process.cwd(), "content/fix-failed-cron-job-automatically.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
