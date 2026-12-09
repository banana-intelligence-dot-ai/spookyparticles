import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "Monitor Vercel from an AI agent";
const DESCRIPTION =
  "Connect Spooky Particles so Claude Code or Codex hears about failed Vercel deploys at session start, or checks them through MCP or REST.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/monitor-vercel-from-an-agent" },
};

const FAQ = [
  ["How do I monitor Vercel from an AI agent?", "Connect Spooky Particles, turn on agent alerts, and give your coding agent the Spooky MCP server or REST endpoint. Open problems reach Claude Code or Codex at session start."],
  ["How does my coding agent know a Vercel deploy failed?", "Spooky Particles brings the build log line into the next Claude Code or Codex session. Claude Code also checks before later prompts and speaks only when the list changed."],
  ["Can any coding agent check what is broken?", "Yes. Any agent can call the whats_broken MCP tool or GET /api/v1/incidents with a Spooky API key sent as a bearer header."],
  ["Does Spooky Particles change my code?", "No. Spooky Particles never changes your code itself."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/monitor-vercel-from-an-agent.md. Keep FAQ in step with it. */
export default function MonitorVercelFromAgentPage() {
  const md = readFileSync(path.join(process.cwd(), "content/monitor-vercel-from-an-agent.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
