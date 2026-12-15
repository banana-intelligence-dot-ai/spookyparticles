import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";
import { FAQ } from "./faq";

const TITLE = "GitHub Actions jobs not starting: spending limit";
const DESCRIPTION =
  "Why GitHub Actions jobs end with 0 steps and a billing annotation: the spending limit. How to check minutes used, raise the budget, and cut usage.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/github-actions-spending-limit" },
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/github-actions-spending-limit.md. Keep FAQ in step with it. */
export default function GitHubActionsSpendingLimitPage() {
  const md = readFileSync(path.join(process.cwd(), "content/github-actions-spending-limit.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
