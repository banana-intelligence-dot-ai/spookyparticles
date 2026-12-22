import { beforeEach, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";

vi.mock("next/server", () => ({ connection: async () => undefined }));
const mocks = vi.hoisted(() => ({ requireActor: vi.fn(), storedCronOffer: vi.fn(), watchFoundCrons: vi.fn() }));
vi.mock("@/lib/require-actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/vercel-crons-offer", () => ({ storedCronOffer: mocks.storedCronOffer, watchFoundCrons: mocks.watchFoundCrons }));

import { toolsFor } from "@/lib/mcp/tools";
import { GET, POST } from "./route";

const actor: Actor = { userId: "owner-1", via: "api_key", scopes: ["read", "write"], apiKeyId: "key-1", label: "api_key:key-1" };
const request = (method: string) => new Request("https://spooky.example/api/v1/vercel-crons", { method });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireActor.mockResolvedValue(actor);
});

it("GET keeps the cron fields and says when the Schedules list was refused", async () => {
  mocks.storedCronOffer.mockResolvedValue({
    crons: [{ connectionId: "conn-1", projectId: "prj-1", projectName: "site", path: "/api/daily", schedule: "0 1 * * *", timeZone: "UTC" }],
    schedulesRefused: true,
  });
  const response = await GET(request("GET"), undefined);
  expect(await response.json()).toEqual({ count: 1, crons: [{ project: "site", path: "/api/daily", schedule: "0 1 * * *" }], schedulesRefused: true });
});

it("POST and the MCP tool return the same watched count and refusal field", async () => {
  const answer = { watched: 1, schedulesRefused: true };
  mocks.watchFoundCrons.mockResolvedValue(answer);
  const response = await POST(request("POST"), undefined);
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual(answer);
  expect(await toolsFor(actor).watch_vercel_crons.run({})).toEqual(answer);
});
