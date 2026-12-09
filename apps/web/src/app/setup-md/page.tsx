import { readFileSync } from "node:fs";
import path from "node:path";
import type { Metadata } from "next";
import { LegalPage } from "../terms/legal-page";

const TITLE = "What is a setup.md file for AI agents?";
const DESCRIPTION =
  "A setup.md is a plain Markdown file an AI agent follows to set up a tool. Spooky's setup keeps OAuth tokens and its read key out of chat.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/setup-md" },
};

const FAQ = [
  ["What is a setup.md file?", "A setup.md is a plain Markdown file an AI agent fetches and follows to set a tool up for its person. It can mix commands the agent runs with links and approvals for its person."],
  ["How does Spooky's setup.md work?", "Spooky serves current instructions as numbered Markdown steps for the agent to follow in order. The agent runs commands. The person opens connection links and approves a sign-in code. Spooky then gives the agent a read key that is saved in the Keychain on a Mac, or in a protected file elsewhere, and never passed through chat."],
];

const jsonLd = [
  {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  },
];

/** Source text in content/setup-md.md. Keep FAQ in step with it. */
export default function SetupMdPage() {
  const md = readFileSync(path.join(process.cwd(), "content/setup-md.md"), "utf8");
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <LegalPage markdown={md} />
    </>
  );
}
