import { Suspense } from "react";
import { connection } from "next/server";
import { AgentsView } from "./agents-view";
import { ClaudeSetup } from "./claude-setup";

export const metadata = { title: "Agents" };

async function AgentsRequest() {
  await connection();
  return <AgentsView {...(process.env.CLAUDE_SETUP_OPEN === "1" ? { extra: <ClaudeSetup /> } : {})} />;
}

export default function AgentsPage() {
  return (
    <div className="max-w-5xl">
      <Suspense fallback={<p className="text-[14px] text-fg-3">Loading…</p>}>
        <AgentsRequest />
      </Suspense>
    </div>
  );
}
