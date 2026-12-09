import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Check if a Vercel deployment is live";
const DESCRIPTION =
  "Check whether a Vercel deployment is live by hand, from the CLI, or with Spooky's push check for a commit and expected page text.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/check-vercel-deploy-is-live" },
};

const FAQ = [
  ["How can an agent tell whether my Vercel push went live?", "Spooky's push check takes a repo, commit SHA and expected text. It checks whether the commit is live in production and whether the production page answers 200 and shows that text. live is true only when both checks pass."],
  ["Did my Vercel deploy go live if its status is Ready?", "Ready tells you the deployment completed, but check the production URL too. Look for the exact text or change from your commit to confirm that the page people visit shows it."],
  ["When is checking by hand enough?", "For one deployment, the dashboard, live URL and CLI are often enough. Use Spooky's push check when you want your agent to check the commit and live page together or repeat the same check after another push."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/check-vercel-deploy-is-live.md. Keep FAQ in step with it. */
export default function CheckVercelDeployIsLivePage() {
  const md = readFileSync(path.join(process.cwd(), "content/check-vercel-deploy-is-live.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
