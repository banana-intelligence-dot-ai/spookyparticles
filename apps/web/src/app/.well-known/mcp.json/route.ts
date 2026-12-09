import { discoveryGet } from "@/lib/discovery/http";
import { mcpServerCard } from "@/lib/discovery/mcp-card";

export const GET = discoveryGet(mcpServerCard);
