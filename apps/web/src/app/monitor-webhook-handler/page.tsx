import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Know when your webhook handler stops working";
const DESCRIPTION =
  "Monitor webhook failures with a check-in that alerts when a webhook handler goes quiet, and use request history where Spooky can read it on Vercel.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/monitor-webhook-handler" },
};

const FAQ = [
  ["How do I know when a webhook handler stops working?", "Ping a Spooky check-in after each event is processed. Use count mode with a daily threshold, so a quiet handler raises an alert."],
  ["Does Spooky receive or replay webhooks?", "No. Spooky does not receive or replay webhooks. The handler calls its check-in link after it processes an event."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/monitor-webhook-handler.md. Keep FAQ in step with it. */
export default function MonitorWebhookHandlerPage() {
  const md = readFileSync(path.join(process.cwd(), "content/monitor-webhook-handler.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
