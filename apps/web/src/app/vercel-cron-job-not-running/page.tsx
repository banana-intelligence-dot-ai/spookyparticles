import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { buttonStyles } from "@/components/ui";
import { splitAnswer } from "@/lib/answer-figure";
import { vercelIntegrationConfig } from "@/lib/env";
import { vercelInstallStartUrl } from "@/lib/vercel-install-url";
import { LegalPage } from "../terms/legal-page";
import { FAQ } from "./faq";

const TITLE = "Vercel cron job not running: causes";
const DESCRIPTION =
  "Why a Vercel cron job isn't running: preview deployments, plan limits, UTC, CRON_SECRET, redirects, timeouts. Add one line so you hear next time.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/vercel-cron-job-not-running" },
};

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/vercel-cron-job-not-running.md. Keep FAQ in step with it. */
export default function VercelCronJobNotRunningPage() {
  const { markdown: md, figure } = splitAnswer(readFileSync(path.join(process.cwd(), "content/vercel-cron-job-not-running.md"), "utf8"));
  const installEnabled = Boolean(vercelIntegrationConfig());
  const installUrl = vercelInstallStartUrl("h7");
  const answer = installEnabled
    ? md.replace("Paste this into your coding agent:", `[Install on Vercel](${installUrl})\n\nPaste this into your coding agent:`)
    : md;
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={answer} afterIntro={figure} afterTitle={installEnabled ? <div className="mb-5 flex flex-wrap items-center gap-3"><a href={installUrl} className={buttonStyles.primary}>Install on Vercel</a><span>Watches every cron in your Vercel projects.</span></div> : null} />
    </>
  );
}
