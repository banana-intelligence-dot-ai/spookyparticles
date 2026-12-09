import { after } from "next/server";
import { agentClient, shouldCountAgentUse } from "@/lib/agent-use-policy";

type AnonymousAgentDoor = "demo" | "discovery";

/** Anonymous accounting never reads credentials and never sends Vercel Analytics. */
export function recordAnonymousAgentUse(req: Request, door: AnonymousAgentDoor): void {
  if (!shouldCountAgentUse(req)) return;
  const agent = agentClient(req.headers.get("user-agent"));

  try {
    after(async () => {
      try {
        const { recordUsage } = await import("@/lib/analytics/usage");
        await recordUsage({
          event: "agent_use",
          userId: null,
          props: { door, agent, who: "anonymous" },
        });
      } catch {
        // Counting must never break a keyless response.
      }
    });
  } catch {
    // Scheduling accounting must never break a keyless response.
  }
}

/** Demo accounting never reads credentials and never sends Vercel Analytics. */
export function recordDemoAgentUse(req: Request): void {
  recordAnonymousAgentUse(req, "demo");
}
