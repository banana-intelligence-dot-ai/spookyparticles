import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";
import { CANONICAL, DESCRIPTION, faqJsonLd, TITLE } from "./faq";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: CANONICAL },
};

/** Source text in content/cronitor-alternative.md. Rival claims are listed in rival-facts.json and re-checked by scripts/check-rival-claims.sh. */
export default function CronitorAlternativePage() {
  const md = readFileSync(path.join(process.cwd(), "content/cronitor-alternative.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd()).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
