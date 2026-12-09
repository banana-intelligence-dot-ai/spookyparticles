import { beforeEach, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { createJob } from "@/lib/checkins";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: () => undefined }));
vi.mock("@/lib/require-actor", () => ({ requireActor: async () => ({ userId: "user-1", label: "api_key:k1", via: "api_key", scopes: ["write"] }) }));
vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));
vi.mock("@/lib/checkins", async (original) => ({ ...await original<typeof import("@/lib/checkins")>(), createJob: vi.fn() }));

const { POST } = await import("@/app/api/v1/checkins/route");
const post = (body: Record<string, unknown>) => POST(new Request("https://spookyparticles.com/api/v1/checkins", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
}), undefined);
const attributions: Record<string, unknown>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  attributions.length = 0;
  vi.mocked(createJob).mockResolvedValue({ id: "job-1", name: "Sample", pingUrl: null } as never);
  vi.mocked(getDb).mockReturnValue({
    insert: (table: unknown) => {
      expect(table).toBe(schema.usageEvents);
      return { values: async (row: Record<string, unknown>) => { attributions.push(row); } };
    },
  } as never);
});

it("records both CLI attributions when the create route is called twice", async () => {
  expect((await post({ name: "Sample", periodMinutes: 60, ref: "cli" })).status).toBe(201);
  expect((await post({ name: "Sample", periodMinutes: 60, ref: "cli" })).status).toBe(201);
  expect(attributions).toEqual([
    expect.objectContaining({ event: "checkin_created", userId: "user-1", ref: "cli" }),
    expect.objectContaining({ event: "checkin_created", userId: "user-1", ref: "cli" }),
  ]);
});

it("rejects invalid refs before creating a job", async () => {
  const response = await post({ name: "Sample", periodMinutes: 60, ref: "cli?token=private" });
  expect(response.status).toBe(400);
  expect(createJob).not.toHaveBeenCalled();
  expect(attributions).toEqual([]);
});
