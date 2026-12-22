import type { Actor } from "@/lib/actor";
import { createWindowLimiter } from "@/lib/ip-limit";
import type { ToolRegistry } from "./protocol";
import { buildMcpToolSurface } from "./consolidation";
import { toolsFor } from "./tools";

/**
 * Methods answered with no key, so a directory health check can see what this server is.
 * Everything else, including every tools/call, still needs a Bearer agent key.
 * notifications/initialized is the no-reply message a client sends right after initialize.
 */
export const KEYLESS_METHODS: ReadonlySet<string> = new Set(["initialize", "ping", "tools/list", "notifications/initialized"]);

/** True only when the body is one JSON object whose method is keyless. Any array is refused: MCP 2025-06-18 dropped batching, and one limiter hit must not buy many replies. */
export function isKeylessBody(raw: string): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return false; }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) &&
    typeof (parsed as { method?: unknown }).method === "string" && KEYLESS_METHODS.has((parsed as { method: string }).method);
}

/** Same in-memory limiter the unclaimed check-in create path uses: per client IP, kept in this process only. */
export const KEYLESS_PER_IP = [{ count: 60, perSeconds: 60 }] as const;
export const allowKeyless = createWindowLimiter({ limits: KEYLESS_PER_IP });

/**
 * The tool list a keyless caller sees: every tool a key with every scope gets. Only names, descriptions and
 * schemas are ever read from it. The actor is a placeholder, and every run is a stub that throws.
 */
const placeholder: Actor = { userId: "", via: "api_key", scopes: ["read", "write", "approve"], label: "keyless" };
export const describeTools = (): ToolRegistry => Object.fromEntries(Object.entries(buildMcpToolSurface(toolsFor(placeholder)).listed).map(([name, tool]) => [name, {
  ...tool,
  resolve: () => null,
  run: async () => { throw new Error("Tools cannot run without a key"); },
}]));
