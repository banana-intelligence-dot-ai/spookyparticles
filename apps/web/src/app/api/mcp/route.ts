import { api, json } from "@/lib/http";
import { handleJsonRpc, type ResolvedToolCall } from "@/lib/mcp/protocol";
import { handleKeyedMcp } from "@/lib/mcp/keyed";
import { recordAgentUse } from "@/lib/agent-use";
import { connection } from "next/server";
import { allowKeyless, describeTools, isKeylessBody } from "@/lib/mcp/keyless";
import { clientIp } from "@/lib/ip-limit";
import { METADATA } from "@/lib/claude-oauth";

export const GET = async (_req: Request) => {
  await connection();
  return new Response(null, { status: 405, headers: { Allow: "POST", "cache-control": "no-store" } });
};

export const POST = api(async (req) => {
  const resolvedToolCalls: ResolvedToolCall[] = [];
  try {
    // A cookie must never authenticate the MCP route. requireActor shares the REST key path.
    if (!/^Bearer\s+\S+$/i.test(req.headers.get("authorization")?.trim() ?? "")) {
      // No key: describe the server only (initialize, ping, tools/list), so directory checks can read it. Anything else is 401.
      const body = await req.text();
      if (isKeylessBody(body)) {
        if (!allowKeyless(clientIp(req))) {
          return json({ error: "Too many requests without a key. Send a Bearer agent key, or try again in a minute." }, { status: 429, headers: { "retry-after": "60" } });
        }
        const response = await handleJsonRpc(body, describeTools());
        if (response === null || (Array.isArray(response) && response.length === 0)) {
          return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
        }
        return json(response);
      }
      return json({ error: "A Bearer agent key is required" }, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${METADATA()}"` } });
    }
    return await handleKeyedMcp(req, METADATA(), false, resolvedToolCalls);
  } finally {
    const metadata = resolvedToolCalls.length === 1 ? resolvedToolCalls[0] : undefined;
    if (metadata) recordAgentUse(req, "mcp", metadata);
    else recordAgentUse(req, "mcp");
  }
});
