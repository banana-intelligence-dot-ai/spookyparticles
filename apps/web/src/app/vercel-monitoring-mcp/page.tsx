import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { LegalPage } from "../terms/legal-page";
import { CLAUDE_MCP_ADDRESS, CLAUDE_SETUP_STEPS } from "@/lib/claude-setup";

const TITLE = "Vercel monitoring MCP server";
const DESCRIPTION =
  "Use Spooky Particles' Vercel monitoring MCP server to ask what is broken, check pushes, and inspect Vercel projects and scheduled jobs.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/vercel-monitoring-mcp" },
};

const FAQ = [
  ["What is a Vercel monitoring MCP server?", "It gives a coding agent tools for checking deployments, projects and jobs. Vercel's MCP server answers on request, while Spooky watches and tells your agent what is broken."],
  ["How do I connect it?", "Set SPOOKY_API_KEY in the agent's environment, then connect to the Spooky MCP server at https://spookyparticles.com/api/mcp with an Authorization bearer header."],
  ["What can my agent ask?", "It can ask what is broken, list open items, check whether a push landed, inspect a commit outcome or project, and list scheduled jobs."],
  ["Does it change my code?", "No. Spooky never changes your code itself."],
  ["How much does it cost?", "Free, requires your own coding agent."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Shown only when CLAUDE_SETUP_OPEN is "1", read per request. The rest of the page stays static. */
async function ClaudeSteps() {
  await connection();
  if (process.env.CLAUDE_SETUP_OPEN !== "1") return null;
  return (
    <section className="my-8 text-[16px] text-fg-2">
      <h2 className="text-[20px] font-medium text-fg">Use Spooky in Claude</h2>
      <p className="mt-3">Address: <code className="select-text break-all text-fg">{CLAUDE_MCP_ADDRESS}</code></p>
      <ol className="mt-3 list-decimal space-y-2 pl-5">{CLAUDE_SETUP_STEPS.map((step) => <li key={step}>{step}</li>)}</ol>
    </section>
  );
}

/** Source text in content/vercel-monitoring-mcp.md. Keep FAQ in step with it. */
export default function VercelMonitoringMcpPage() {
  const md = readFileSync(path.join(process.cwd(), "content/vercel-monitoring-mcp.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} afterIntro={<Suspense fallback={null}><ClaudeSteps /></Suspense>} />
    </>
  );
}
