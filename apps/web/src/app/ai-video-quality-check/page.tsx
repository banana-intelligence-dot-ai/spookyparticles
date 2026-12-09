import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "How do I automatically check a generated video for black frames, silence or out-of-sync audio?";
const DESCRIPTION =
  "Run Spooky's show-check.mjs after publishing a video. Check black stretches, silence, and audio offset, then report the result through a fixer_only check-in.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/ai-video-quality-check" },
};

const FAQ = [
  ["What does the video check measure?", "The script checks for missing streams, black stretches over 1 second, silence over 3 seconds, and audio offset over 200 milliseconds by default."],
  ["How do I connect it to a Spooky check-in?", "Create a scheduled check-in with alertMode set to fixer_only, and pipe its ping link into a repository secret."],
  ["What command runs after publication?", "Run node show-check.mjs with a local video file or HTTPS URL and the check-in link from a secret environment variable."],
  ["Can I change the limits and alert route?", "Use --max-black, --max-silence, and --max-offset-ms to change the limits. fixer_only keeps person channels quiet while the agent inbox remains available."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/ai-video-quality-check.md. Keep FAQ in step with it. */
export default function AiVideoQualityCheckPage() {
  const md = readFileSync(path.join(process.cwd(), "content/ai-video-quality-check.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
