import { ApiError, json } from "@/lib/http";
import { requireActor } from "@/lib/require-actor";
import { handleJsonRpc, type ResolvedToolCall, type ToolRegistry } from "./protocol";
import { toolsFor } from "./tools";
import { buildMcpToolSurface } from "./consolidation";

export async function mcpActor(req: Request, metadata: string) {
  try {
    return await requireActor(req, "read");
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return json({ error: "Invalid Bearer agent key" }, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${metadata}", error="invalid_token"` } });
    }
    throw err;
  }
}

/** At /mcp a check can't be given a fallback workflow: the approve page promises only the fix job. The field is unlisted and refused. */
export function withoutFallback(tools: ToolRegistry): ToolRegistry {
  const out = { ...tools };
  for (const name of ["create_job", "update_job"]) {
    if (!Object.hasOwn(out, name)) continue;
    const { fallback: _fallback, ...properties } = out[name].inputSchema.properties ?? {};
    out[name] = { ...out[name], inputSchema: { ...out[name].inputSchema, properties } };
  }
  return out;
}

export async function handleKeyedMcp(req: Request, metadata: string, listedOnly: boolean, resolvedToolCalls: ResolvedToolCall[]) {
  const actor = await mcpActor(req, metadata);
  if (actor instanceof Response) return actor;
  const surface = buildMcpToolSurface(listedOnly ? withoutFallback(toolsFor(actor)) : toolsFor(actor));
  const response = await handleJsonRpc(await req.text(), listedOnly ? { listed: surface.listed, callable: surface.listed } : surface, {
    onResolvedToolCall: (item) => resolvedToolCalls.push(item),
  });
  if (response === null || (Array.isArray(response) && response.length === 0)) {
    return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  }
  return json(response);
}
