import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";
import { FAQ } from "./faq";
import { renderAnswer } from "./snippet";

const TITLE = "Supabase pg_cron job failed silently: get alerted";
const DESCRIPTION =
  "A pg_cron job on Supabase can fail or be skipped with no message. Wrap it in a short SQL block that pings a Spooky check-in after the job succeeds.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/supabase-pg-cron-job-failed-silently" },
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/supabase-pg-cron-job-failed-silently.md. The SQL comes from snippet.sql. Keep FAQ in step with the text. */
export default function SupabasePgCronJobFailedSilentlyPage() {
  const md = readFileSync(path.join(process.cwd(), "content/supabase-pg-cron-job-failed-silently.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={renderAnswer(md)} />
    </>
  );
}
