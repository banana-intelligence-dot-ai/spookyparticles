import { expect, it, vi } from "vitest";

vi.mock("@/components/brand", () => ({ Footer: () => null }));
vi.mock("@/components/site-header", () => ({ SiteHeader: () => null }));
vi.mock("@/lib/env", () => ({ vercelSignInConfig: () => null }));
vi.mock("./link-approve", () => ({ LinkApprove: () => null }));

import { generateMetadata } from "./page";

it("claim URL uses the Claim a check-in page title", async () => {
  await expect(generateMetadata({ searchParams: Promise.resolve({ claim: "" }) })).resolves.toMatchObject({ title: "Claim a check-in", robots: { index: false, follow: false } });
  await expect(generateMetadata({ searchParams: Promise.resolve({}) })).resolves.toMatchObject({ title: "Approve an agent", robots: { index: false, follow: false } });
});
