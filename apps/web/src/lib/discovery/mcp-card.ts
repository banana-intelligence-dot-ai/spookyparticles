import type { Actor } from "@/lib/actor";
import { toolsFor } from "@/lib/mcp/tools";

const origin = "https://spookyparticles.com";
const discoveryActor: Actor = {
  userId: "discovery",
  via: "api_key",
  scopes: ["read", "write", "approve"],
  label: "discovery",
};

export const mcpServerCard = {
  name: "Spooky Particles",
  description: "DevOps monitoring for Vercel projects and scheduled jobs, with evidence for coding agents.",
  mcp: {
    endpoint: `${origin}/api/mcp`,
    transport: "streamable-http",
    auth: { type: "bearer", setup: `${origin}/setup.md` },
  },
  demo: { endpoint: `${origin}/api/mcp/demo`, auth: "none" },
  tools: Object.keys(toolsFor(discoveryActor)).sort(),
  links: {
    agents: `${origin}/agents.md`,
    openapi: `${origin}/openapi.json`,
    setup: `${origin}/setup.md`,
  },
} as const;
