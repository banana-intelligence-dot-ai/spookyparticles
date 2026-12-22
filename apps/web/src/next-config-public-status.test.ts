import { expect, it } from "vitest";
import { nextConfig, PUBLIC_STATUS_PAGE_HEADER } from "../next.config";

it("gives every public status page the exact 60-second public cache header", async () => {
  expect(PUBLIC_STATUS_PAGE_HEADER).toEqual({
    source: "/s/:slug",
    headers: [{ key: "Cache-Control", value: "public, max-age=60, s-maxage=60" }],
  });
  expect(await nextConfig.headers?.()).toContainEqual(PUBLIC_STATUS_PAGE_HEADER);
});
