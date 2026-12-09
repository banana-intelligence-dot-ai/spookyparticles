import { badDemoStep, parseDemoStep } from "@/lib/demo/responses";
import { DEMO_CACHE_HEADERS, demoApi, demoJson } from "@/lib/demo/http";
import { demoMcpProfile, demoTools } from "@/lib/demo/tools";
import { handleJsonRpc } from "@/lib/mcp/protocol";

export const GET = demoApi(async () => new Response(null, {
  status: 405,
  headers: { Allow: "POST", ...DEMO_CACHE_HEADERS },
}));

export const POST = demoApi(async (request) => {
  const rawStep = new URL(request.url).searchParams.get("step");
  const step = rawStep === null ? "broken" : parseDemoStep(rawStep);
  if (!step) return demoJson(badDemoStep, { status: 400 });
  const response = await handleJsonRpc(await request.text(), demoTools(step), demoMcpProfile);
  if (response === null || (Array.isArray(response) && response.length === 0)) {
    return new Response(null, { status: 202, headers: DEMO_CACHE_HEADERS });
  }
  return demoJson(response);
});
