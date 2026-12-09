import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";
import { FAQ } from "./faq";

const TITLE = "GitHub Actions schedule not running";
const DESCRIPTION =
  "Why a scheduled GitHub Actions workflow stops or runs late: 60 days idle, busy hours, default branch, UTC, forks. Add a check-in step so you hear next time.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/github-actions-schedule-not-running" },
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/github-actions-schedule-not-running.md. Keep FAQ in step with it. */
export default function GitHubActionsScheduleNotRunningPage() {
  const md = readFileSync(path.join(process.cwd(), "content/github-actions-schedule-not-running.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
