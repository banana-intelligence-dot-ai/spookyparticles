import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Monitor a JSON endpoint value on schedule";
const DESCRIPTION =
  "Monitor a JSON endpoint value on a schedule and alert when fields such as date or sentCount do not match the expected API response.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/monitor-json-endpoint" },
};

const FAQ = [
  ["How do I monitor a JSON endpoint value?", "Create a scheduled job with a public HTTPS JSON URL and one or more rules. Each rule names a response path and compares its value with eq, gte, lte, gt, lt, or exists. $today means today's date in the check's time zone."],
  ["What happens when the API response is wrong?", "The check reports a failed run and includes the failed rules in its note, such as the expected value and the value it received. Spooky uses the scheduled job alert path for that failure."],
  ["When is a plain cron or uptime ping enough instead?", "A plain cron is enough when you only need to make the request. An uptime ping is enough when you only need to know whether the URL answers. Use an outcome check when specific response values decide whether the work succeeded."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/monitor-json-endpoint.md. Keep FAQ in step with it. */
export default function MonitorJsonEndpointPage() {
  const md = readFileSync(path.join(process.cwd(), "content/monitor-json-endpoint.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
