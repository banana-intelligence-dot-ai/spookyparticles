/**
 * GET /setup-full.md: the complete setup guide a coding agent fetches only
 * after its human asks to continue past the no-account Start steps.
 *
 * Served from the app so the guide stays current. Privately cached for five
 * minutes by the cache-control header.
 */
import { after, connection } from "next/server";
import { classifySetupReader } from "@/lib/analytics/setup-reader";
import { cleanArrival, recordUsage } from "@/lib/analytics/usage";
import { recordAgentUse } from "@/lib/agent-use";
import { setupMarkdown } from "@/lib/setup-markdown";

export async function GET(request: Request) {
  await connection();
  recordAgentUse(request, "setup_full_md");
  const reader = classifySetupReader(request.headers.get("user-agent"));
  const arrival = cleanArrival({ ref: new URL(request.url).searchParams.get("ref"), path: "/setup-full.md" });
  after(async () => {
    try {
      await recordUsage({ event: "setup_full_md_read", arrival, props: { reader } });
    } catch {
      // Counting must never break the setup response.
    }
  });
  const body = setupMarkdown(arrival.ref);
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "private, max-age=300" },
  });
}
