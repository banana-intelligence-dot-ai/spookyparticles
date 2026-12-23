import { api, json } from "@/lib/http";
import { recordAgentUse } from "@/lib/agent-use";
import { MCP_METADATA } from "@/lib/claude-oauth";
import { handleKeyedMcp, mcpActor } from "@/lib/mcp/keyed";
import type { ResolvedToolCall } from "@/lib/mcp/protocol";

function missingKey(req: Request) {
  const authorization = req.headers.get("authorization");
  if (/^Bearer\s+\S+$/i.test(authorization?.trim() ?? "")) return null;
  return json({ error: "A Bearer agent key is required" }, { status: 401,
    headers: { "WWW-Authenticate": `Bearer resource_metadata="${MCP_METADATA()}"${authorization !== null ? ', error="invalid_token"' : ""}` } });
}

export const GET = api(async (req) => {
  const missing = missingKey(req);
  if (missing) return missing;
  const actor = await mcpActor(req, MCP_METADATA());
  if (actor instanceof Response) return actor;
  return new Response(null, { status: 405, headers: { Allow: "POST", "cache-control": "no-store" } });
});

export const POST = api(async (req) => {
  const resolvedToolCalls: ResolvedToolCall[] = [];
  try {
    return missingKey(req) ?? await handleKeyedMcp(req, MCP_METADATA(), true, resolvedToolCalls);
  } finally {
    const metadata = resolvedToolCalls.length === 1 ? resolvedToolCalls[0] : undefined;
    if (metadata) recordAgentUse(req, "mcp", metadata);
    else recordAgentUse(req, "mcp");
  }
});
