import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Alert when a cron job's number crosses a limit";
const DESCRIPTION =
  "Send the job's number with each check-in. Choose a cap, daily threshold, or milestone so the number can trigger the alert you need.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/alert-on-job-value" },
};

const FAQ = [
  [
    "How do I alert when a cron job's number crosses a limit?",
    "Add the number to the job's check-in ping. Then choose the limit type and how each new value should be handled.",
  ],
  ["How can a cron job send its number?", 'Add ?value=123 to the check-in ping.'],
  [
    "How do total and count differ?",
    "Total makes each new value replace the last value. Count adds values through the UTC day.",
  ],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/alert-on-job-value.md. Keep FAQ in step with it. */
export default function AlertOnJobValuePage() {
  const md = readFileSync(path.join(process.cwd(), "content/alert-on-job-value.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
