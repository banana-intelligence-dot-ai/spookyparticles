import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ publicBadgeJob: vi.fn() }));
vi.mock("@/lib/public-job-status", async (original) => ({
  ...(await original<typeof import("@/lib/public-job-status")>()),
  publicBadgeJob: mocks.publicBadgeJob,
}));

import { GET } from "./route";
import { UNKNOWN_STATUS_BADGE } from "@/lib/public-status-badge";

const call = (slug: string) => GET(new Request(`https://spookyparticles.com/b/${slug}`), { params: Promise.resolve({ slug }) });
const secrets = ["PING_TOKEN_SECRET", "user_secret_1", "owner@example.com", "private-project", "private-owner", "private-note"];

beforeEach(() => vi.clearAllMocks());

it("returns an enabled job as a cached SVG without private job fields", async () => {
  mocks.publicBadgeJob.mockResolvedValue({
    name: `worker <&"`, status: "up", lastCheckIn: "2026-12-18T12:00:00Z",
    token: secrets[0], userId: secrets[1], email: secrets[2], project: secrets[3], owner: secrets[4], lastNote: secrets[5],
  });
  const response = await call("opaque_slug_1234567890.svg");
  const body = await response.text();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
  expect(body).toContain("spooky is watching");
  expect(body).toContain("worker &lt;&amp;&quot;");
  for (const secret of secrets) expect(body).not.toContain(secret);
});

it("makes off, deleted, malformed, and unknown slugs the same grey image", async () => {
  mocks.publicBadgeJob.mockResolvedValue(null);
  const bodies = await Promise.all([
    call("off_job_slug_123456789.svg"),
    call("deleted_slug_1234567890.svg"),
    call("bad.svg"),
    call("never_existed_123456789.svg"),
  ].map(async (response) => (await response).text()));
  expect(new Set(bodies)).toEqual(new Set([UNKNOWN_STATUS_BADGE]));
  expect(UNKNOWN_STATUS_BADGE).toContain("#9F9F9F");
});
