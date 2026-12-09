export type AgentClient = "claude" | "chatgpt" | "gemini" | "cursor" | "grok" | "perplexity" | "other";

export function agentClient(userAgent: string | null): AgentClient {
  const value = userAgent ?? "";
  if (/googlebot/i.test(value)) return "other";
  if (/claude|anthropic/i.test(value)) return "claude";
  if (/openai|chatgpt/i.test(value)) return "chatgpt";
  if (/gemini|google-extended/i.test(value)) return "gemini";
  if (/cursor/i.test(value)) return "cursor";
  if (/grok|xai/i.test(value)) return "grok";
  if (/perplexity/i.test(value)) return "perplexity";
  return "other";
}

export function shouldCountAgentUse(req: Request): boolean {
  if (process.env.VERCEL_ENV !== "production") return false;
  if (new URL(req.url).searchParams.get("notrack") === "1") return false;
  if (req.headers.get("x-spooky-monitor") === "1") return false;
  // The dashboard's own fetches: a signed-in browser on our origin, with no key. Not an agent.
  // Same-origin is checked first, so an agent's request never has its Authorization header read here.
  if (req.headers.get("sec-fetch-site") === "same-origin" && !req.headers.has("authorization")) return false;
  const userAgent = req.headers.get("user-agent") ?? "";
  return !/SpookyParticles-Monitor/i.test(userAgent) && !/uptime|healthcheck/i.test(userAgent);
}
