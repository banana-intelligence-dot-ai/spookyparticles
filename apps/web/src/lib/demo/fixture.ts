import type { DeployIncident } from "@/lib/incidents-core";

export const DEMO_PROJECT = "spooky-demo/sample-shop";
export const DEMO_ANCHOR = Date.parse("2026-11-30T12:00:00.000Z");
export const DEMO_NOW = DEMO_ANCHOR + 5 * 60_000;

const isoAfter = (minutes: number) => new Date(DEMO_ANCHOR + minutes * 60_000).toISOString();

export const sampleFixture = {
  project: DEMO_PROJECT,
  deployments: [
    {
      state: "ERROR" as const,
      environment: "production" as const,
      at: isoAfter(0),
      cause: "Module not found: Can't resolve '@/components/CartSummary'",
      commit: {
        sha: "8f35a71d251e9c1ab9fc874aa5af67dcdb48c281",
        ref: "main",
        message: "Add cart summary to checkout",
      },
    },
    {
      state: "READY" as const,
      environment: "production" as const,
      at: isoAfter(4),
      cause: null,
      commit: {
        sha: "c143fe209fcb23d76171dcf3dacaa1511a2b4f72",
        ref: "main",
        message: "Fix cart summary import path",
      },
    },
  ],
  readAt: isoAfter(5),
} as const;

export const sampleBrokenIncident: DeployIncident = {
  kind: "deploy_failed",
  key: "vercel:sample-shop:dpl_demo_failed",
  project: DEMO_PROJECT,
  environment: "production",
  host: "Vercel",
  state: "ERROR",
  at: sampleFixture.deployments[0].at,
  url: "https://sample-shop.example",
  cause: sampleFixture.deployments[0].cause,
  logTail: [
    "./src/app/checkout/page.tsx",
    "Module not found: Can't resolve '@/components/CartSummary'",
    "Error: Command npm run build exited with 1",
  ],
  inspectorUrl: "https://example.com/sample-shop/deployments/dpl_demo_failed",
  commit: { ...sampleFixture.deployments[0].commit, agent: null },
  alarm: null,
  source: "Vercel build log",
};

export const demoCheckedAt = (step: "broken" | "fixed") => isoAfter(step === "broken" ? 1 : 5);
export const demoReadAt = (step: "broken" | "fixed") => isoAfter(step === "broken" ? 1 : 5);
