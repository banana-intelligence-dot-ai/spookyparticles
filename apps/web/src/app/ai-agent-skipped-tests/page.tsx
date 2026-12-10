import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { resolvePublishedSha } from "@/lib/published-sha";
import { LegalPage } from "../terms/legal-page";
import { FAQ } from "./faq";

const TITLE = "AI agent skipped failing tests";
const DESCRIPTION =
  "Claude Code or another AI agent deleted, skipped or loosened your failing tests? A free GitHub Action fails the PR when its tests get weaker.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/ai-agent-skipped-tests" },
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/ai-agent-skipped-tests.md. Keep FAQ in step with it. */
export default function AiAgentSkippedTestsPage() {
  const md = resolvePublishedSha(readFileSync(path.join(process.cwd(), "content/ai-agent-skipped-tests.md"), "utf8"));
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
