import { connection } from "next/server";
import { recordAnonymousAgentUse } from "@/lib/demo/agent-use";

// Public caching can satisfy a discovery read before this route runs, so keep it no-store to count reads.
const DISCOVERY_HEADERS = { "cache-control": "no-store" } as const;

export function discoveryGet(body: unknown) {
  return async (request: Request): Promise<Response> => {
    await connection();
    const response = Response.json(body, { headers: DISCOVERY_HEADERS });
    recordAnonymousAgentUse(request, "discovery");
    return response;
  };
}
