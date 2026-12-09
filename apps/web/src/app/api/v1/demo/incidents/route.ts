import { badDemoStep, demoIncidents, parseDemoStep } from "@/lib/demo/responses";
import { demoApi, demoJson } from "@/lib/demo/http";

export const GET = demoApi(async (request) => {
  const step = parseDemoStep(new URL(request.url).searchParams.get("step"));
  if (!step) return demoJson(badDemoStep, { status: 400 });
  return demoJson(demoIncidents(step));
});
