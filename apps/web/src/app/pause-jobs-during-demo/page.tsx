import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Pause scheduled jobs during a demo";
const DESCRIPTION =
  "Set a quiet window before a demo or a call, and every agent and job that checks Spooky Particles holds heavy work until it ends.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/pause-jobs-during-demo" },
};

const FAQ = [
  ["How do I hold deploys during a demo?", "Set a quiet window before a demo or a call, and every agent and job that checks Spooky Particles holds heavy work until it ends."],
  ["What is a quiet window for scheduled jobs?", "It is a planned period for keeping heavy work out of a demo or call. Your run sheet should name its start, end, and the work that can wait."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/pause-jobs-during-demo.md. Keep FAQ in step with it. */
export default function PauseJobsDuringDemoPage() {
  const md = readFileSync(path.join(process.cwd(), "content/pause-jobs-during-demo.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
