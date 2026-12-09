import { badDemoStep, demoConfirm, demoConfirmText, parseDemoStep } from "@/lib/demo/responses";
import { DEMO_CACHE_HEADERS, demoApi, demoJson } from "@/lib/demo/http";

export const GET = demoApi(async (request) => {
  const url = new URL(request.url);
  const step = parseDemoStep(url.searchParams.get("step"));
  if (!step) return demoJson(badDemoStep, { status: 400 });
  if (url.searchParams.get("format") === "text") {
    return new Response(demoConfirmText(step), {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", ...DEMO_CACHE_HEADERS },
    });
  }
  return demoJson(demoConfirm(step));
});
