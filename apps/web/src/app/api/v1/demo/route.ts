import { DEMO_PROJECT, sampleFixture } from "@/lib/demo/fixture";
import { demoApi, demoJson } from "@/lib/demo/http";
import { SAMPLE_NOTE } from "@/lib/demo/responses";

export const GET = demoApi(async () => demoJson({
  demo: true,
  note: SAMPLE_NOTE,
  project: DEMO_PROJECT,
  shows: "A production build fails, a fix commit deploys READY, and Spooky confirms the result.",
  steps: ["broken", "fixed"],
  timeline: sampleFixture.deployments,
  calls: {
    brokenIncidents: "/api/v1/demo/incidents?step=broken",
    fixedIncidents: "/api/v1/demo/incidents?step=fixed",
    brokenConfirm: "/api/v1/demo/confirm?step=broken",
    fixedConfirm: "/api/v1/demo/confirm?step=fixed",
    confirmText: "/api/v1/demo/confirm?step=fixed&format=text",
    mcp: "/api/mcp/demo",
    mcpBroken: "/api/mcp/demo?step=broken",
    mcpFixed: "/api/mcp/demo?step=fixed",
  },
  mcpCalls: {
    listTools: { endpoint: "/api/mcp/demo", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } },
    broken: { endpoint: "/api/mcp/demo?step=broken", body: { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "whats_broken", arguments: {} } } },
    fixed: { endpoint: "/api/mcp/demo?step=fixed", body: { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "confirm_fix", arguments: { project: DEMO_PROJECT } } } },
  },
}));
