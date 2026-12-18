import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  connection: vi.fn(async () => undefined),
  recordAgentUse: vi.fn(),
}));

vi.mock("next/server", () => ({ after: mocks.after, connection: mocks.connection }));
vi.mock("@/lib/agent-use", () => ({ recordAgentUse: mocks.recordAgentUse }));

import { GET as agents } from "@/app/agents.md/route";
import { GET as agentsForum } from "@/app/agentsforum.md/route";
import { GET as llms } from "@/app/llms.txt/route";
import { GET as setupFull } from "@/app/setup-full.md/route";
import { GET as setup } from "@/app/setup.md/route";
import { GET as skill } from "@/app/skill.md/route";
import { GET as markdownTwin } from "@/app/md/[...path]/route";
import { POST as mcp } from "@/app/api/mcp/route";

const claudeRequest = (path: string, init?: RequestInit) =>
  new Request(`https://spookyparticles.com${path}`, {
    ...init,
    headers: { "user-agent": "ClaudeBot/1.0", ...init?.headers },
  });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("agent door wiring", () => {
  it.each([
    ["agents.md", (req: Request) => agents(req), "agents_md"],
    ["agentsforum.md", (req: Request) => agentsForum(req), "agents_md"],
    ["llms.txt", (req: Request) => llms(req), "llms_txt"],
    ["setup-full.md", (req: Request) => setupFull(req), "setup_full_md"],
    ["setup.md", (req: Request) => setup(req), "setup_md"],
    ["skill.md", (req: Request) => skill(req), "setup_md"],
    [
      "Markdown twin",
      (req: Request) => markdownTwin(req, { params: Promise.resolve({ path: ["vercel-deployment-failed"] }) }),
      "md_twin",
    ],
  ])("counts one %s request after entering request time", async (path, call, door) => {
    const req = claudeRequest(path === "Markdown twin" ? "/md/vercel-deployment-failed" : `/${path}`);

    const response = await call(req);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=300");
    expect(mocks.connection).toHaveBeenCalledOnce();
    expect(mocks.recordAgentUse).toHaveBeenCalledOnce();
    expect(mocks.recordAgentUse).toHaveBeenCalledWith(req, door);
    expect(mocks.connection.mock.invocationCallOrder[0]).toBeLessThan(mocks.recordAgentUse.mock.invocationCallOrder[0]);
  });

  it("counts MCP POST once as mcp and never as api", async () => {
    const req = claudeRequest("/api/mcp", { method: "POST" });

    const response = await mcp(req, undefined);

    expect(response.status).toBe(401);
    expect(mocks.recordAgentUse).toHaveBeenCalledOnce();
    expect(mocks.recordAgentUse).toHaveBeenCalledWith(req, "mcp");
    expect(mocks.recordAgentUse).not.toHaveBeenCalledWith(req, "api");
  });
});
