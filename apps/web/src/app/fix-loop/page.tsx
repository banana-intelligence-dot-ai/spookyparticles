import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "The fix loop: automate fixes for failed Vercel deploys and jobs";
const DESCRIPTION =
  "How to automate fixes when a Vercel deploy or scheduled job fails: Spooky finds the break, your own coding agent makes the fix, and Spooky checks it is live.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/fix-loop" },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: "The fix loop: how to automate fixes when a Vercel deploy or scheduled job fails",
  description: DESCRIPTION,
  url: "https://spookyparticles.com/fix-loop",
  datePublished: "2026-12-02",
  author: { "@type": "Person", name: "Nate Peace" },
  publisher: { "@type": "Organization", name: "Banana Intelligence", url: "https://bananaintelligence.ai" },
};

/** The hub essay for the fix loop. Source text in content/fix-loop.md. */
export default function FixLoopPage() {
  const md = readFileSync(path.join(process.cwd(), "content/fix-loop.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
