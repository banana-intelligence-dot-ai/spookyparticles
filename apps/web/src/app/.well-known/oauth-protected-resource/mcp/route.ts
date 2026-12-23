import { appUrl } from "@/lib/env";
import { MCP_RESOURCE } from "@/lib/claude-oauth";
import { connection } from "next/server";

export async function GET() {
  await connection();
  return Response.json({ resource: MCP_RESOURCE(), resource_name: "Spooky", authorization_servers: [appUrl()], scopes_supported: ["read", "write"], bearer_methods_supported: ["header"] });
}
