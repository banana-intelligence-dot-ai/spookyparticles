import { after } from "next/server";
import { track } from "@vercel/analytics/server";
import { recordUsage } from "@/lib/analytics/usage";
import { findApiKeyOwnerByHash } from "@/lib/api-keys";
import { sha256Hex } from "@/lib/crypto";
import { parseIds } from "@/lib/north-star";
import { agentClient, shouldCountAgentUse, type AgentClient } from "@/lib/agent-use-policy";

export { agentClient, shouldCountAgentUse, type AgentClient } from "@/lib/agent-use-policy";

export type AgentDoor = "mcp" | "api" | "demo" | "discovery" | "agents_md" | "llms_txt" | "setup_md" | "setup_full_md" | "md_twin";
type AgentUseWho = "ours" | "outside" | "unknown";
type McpToolMetadata = { tool: string; action?: string };
type AgentUseProps = { door: AgentDoor; agent: AgentClient; who: AgentUseWho; tool?: string; action?: string };

const vercelRequestContext = Symbol.for("@vercel/request-context");
const analyticsOrigin = "https://spookyparticles.com";
const analyticsHeaders = { "user-agent": "SpookyParticles-Server/1.0" };

function trackWithFixedContext(props: AgentUseProps): Promise<void> | undefined {
  const contextGlobal = globalThis as typeof globalThis & { [key: symbol]: unknown };
  const hadContext = Object.hasOwn(contextGlobal, vercelRequestContext);
  const previousContext = contextGlobal[vercelRequestContext];
  const context = {
    headers: analyticsHeaders,
    url: `${analyticsOrigin}/agent-door/${props.door}`,
  };

  if (!Reflect.set(contextGlobal, vercelRequestContext, { get: () => context })) return undefined;
  try {
    return track("agent_use", props, { headers: analyticsHeaders });
  } finally {
    if (hadContext) Reflect.set(contextGlobal, vercelRequestContext, previousContext);
    else Reflect.deleteProperty(contextGlobal, vercelRequestContext);
  }
}

export function recordAgentUse(req: Request, door: AgentDoor, metadata?: McpToolMetadata): void {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization")?.trim() ?? "")?.[1];
  if (metadata && door === "mcp" && !bearer) return;
  if (!shouldCountAgentUse(req)) return;
  const toolProps = metadata ? { tool: metadata.tool, ...(metadata.action === undefined ? {} : { action: metadata.action }) } : {};
  const baseProps = { door, agent: agentClient(req.headers.get("user-agent")), ...toolProps };

  try {
    after(async () => {
      let who: AgentUseWho = "outside";
      if (bearer) {
        try {
          const owner = await findApiKeyOwnerByHash(sha256Hex(bearer));
          const ours = parseIds(process.env.SPOOKY_OUR_USER_IDS);
          const dev = parseIds(process.env.SPOOKY_DEV_USER_IDS);
          if (!owner) who = "unknown";
          else if (ours.has(owner.userId) || dev.has(owner.userId)) who = "ours";
        } catch {
          who = "unknown";
        }
      }

      const props: AgentUseProps = { ...baseProps, who };
      const pending: Promise<unknown>[] = [];
      if (who === "outside") {
        try {
          pending.push(Promise.resolve(trackWithFixedContext(props)));
        } catch {
          // Counting must never break the response.
        }
      }
      try {
        // The first-party recordUsage mirror is the source of truth for agent-use counts.
        pending.push(Promise.resolve(recordUsage({ event: "agent_use", userId: null, props })));
      } catch {
        // Keep the first-party mirror independent from Vercel Analytics.
      }
      await Promise.allSettled(pending);
    });
  } catch {
    // Scheduling analytics must never break the response.
  }
}
