import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Stop two coding agents fixing the same bug";
const DESCRIPTION =
  "Before fixing, an agent claims the break with claim_break, so open_items shows who has it. Another agent can then leave that bug alone.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/claim-a-break-before-fixing" },
};

const FAQ = [
  [
    "How do I stop two agents fixing the same bug?",
    "Use one shared owner before any code changes. The agent with the claim fixes the cause, while every other agent works on a different task.",
  ],
  ["What shows who claimed a break?", "After an agent calls claim_break, open_items shows who has the break."],
  [
    "Who confirms that the fix is in?",
    "The agent asks Spooky to confirm it with confirm_fix instead of closing it on its own word.",
  ],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/claim-a-break-before-fixing.md. Keep FAQ in step with it. */
export default function ClaimABreakBeforeFixingPage() {
  const md = readFileSync(path.join(process.cwd(), "content/claim-a-break-before-fixing.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
