/** #90 Part 3: the homepage and agents.md say any URL works and GitHub is optional, never "Vercel only". */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null, isPending: false }), signIn: { social: async () => ({}) } } }));
vi.mock("@/lib/env", async (original) => ({ ...(await original<typeof import("@/lib/env")>()), vercelSignInConfig: () => ({ clientId: "id", clientSecret: "secret" }) }));

vi.mock("next/cache", () => ({ cacheLife: () => undefined }));
vi.mock("@/lib/public-fixes", () => ({ publicFeed: async () => null }));

const { default: Landing } = await import("../page");
const { GET: agentsMarkdown } = await import("../agents.md/route");

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

const t = text(renderToStaticMarkup(await Landing()));

describe("homepage for any host", () => {
  it("says Vercel or any URL", () => {
    expect(t).toContain("For apps on Vercel, or any URL.");
  });

  it("states the price in the approved words, and none of the banned claims", () => {
    expect(t.match(/Free with your own agent\./g)?.length).toBeGreaterThanOrEqual(2);
    expect(t).toContain("Set it up once. Spooky runs on its own.");
    expect(t).not.toMatch(/self-healing|fixes itself|24\/7|[\u2014\u2013]/i);
  });

  it("keeps the headline and subline", () => {
    expect(t).toContain("Nothing you ship breaks quietly.");
    expect(t).toContain("Spooky automatically catches the break, hands it to your agent, and checks the fix went live.");
  });

  it("never says Vercel only or only sign-in", () => {
    expect(t).not.toMatch(/Vercel only/i);
    expect(t).not.toMatch(/only sign-in/i);
  });
});

describe("agents.md for any host", () => {
  it("no longer says Vercel only, and connecting a host stays a screen action", async () => {
    const body = await (await agentsMarkdown(new Request("https://spookyparticles.com/agents.md"))).text();
    expect(body).toContain("Spooky Particles watches apps built with coding agents, on Vercel or at any URL, and tells");
    expect(body).toMatch(/\| Sign in, connect a host like Vercel, or install on GitHub for the fix job \| \[spookyparticles\.com\]\(https:\/\/spookyparticles\.com\) \| `screen` \|/);
    expect(body).not.toMatch(/Vercel only/i);
    expect(body).not.toMatch(/only sign-in/i);
  });
});
