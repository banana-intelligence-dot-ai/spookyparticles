import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Automatically fix a failed Vercel deploy";
const DESCRIPTION =
  "Learn how to automatically fix a failed Vercel deploy by giving the build error to your coding agent and checking that the next deploy went live.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/fix-failed-vercel-deploy-automatically" },
};

const FAQ = [
  ["Can Spooky automatically fix a failed Vercel deploy?", "Spooky passes the build log line to your coding agent. The agent fixes it and pushes under your repo rules. Spooky's did_my_push_land check then says whether the new deploy went live and the page shows the change."],
  ["Does Spooky change my code?", "No. Spooky never changes code itself. Your own coding agent writes the fix in your repo under your rules."],
  ["Should I fix a Vercel build error by hand?", "Yes. If you can see the error line yourself, fixing it by hand is fine. Automation helps when deploys fail while you are away."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/fix-failed-vercel-deploy-automatically.md. Keep FAQ in step with it. */
export default function FixFailedVercelDeployAutomaticallyPage() {
  const md = readFileSync(path.join(process.cwd(), "content/fix-failed-vercel-deploy-automatically.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
