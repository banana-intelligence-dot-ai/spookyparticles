import { beforeEach, describe, expect, it, vi } from "vitest";

const recordAgentUse = vi.fn();
vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: (...args: unknown[]) => recordAgentUse(...args) }));

const { api } = await import("./http");

describe("api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("records one api door use per request", async () => {
    const req = new Request("https://spookyparticles.com/api/v1/projects");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    await api(handler)(req, undefined);

    expect(recordAgentUse).toHaveBeenCalledOnce();
    expect(recordAgentUse).toHaveBeenCalledWith(req, "api");
  });

  it("does not record non-v1 routes without an explicit door", async () => {
    const req = new Request("https://spookyparticles.com/api/connect/vercel");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    await api(handler)(req, undefined);

    expect(recordAgentUse).not.toHaveBeenCalled();
  });

  it("records an explicit door outside /api/v1", async () => {
    const req = new Request("https://spookyparticles.com/api/mcp");
    const handler = vi.fn(async () => Response.json({ ok: true }));

    await api(handler, "mcp")(req, undefined);

    expect(recordAgentUse).toHaveBeenCalledOnce();
    expect(recordAgentUse).toHaveBeenCalledWith(req, "mcp");
  });
});
