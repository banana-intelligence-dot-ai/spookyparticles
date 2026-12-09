/** #90 Part 1: every sign-in surface shows all three ways in, GitHub first, with no error needed. */
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { buttonStyles } from "@/components/ui";

vi.mock("next/link", () => ({ default: ({ children, href, className }: { children: unknown; href: string; className?: string }) => createElement("a", { href, className }, children as never) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { useSession: () => ({ data: null, isPending: false }), signIn: { social: async () => ({}) } } }));

const { SignIn } = await import("./sign-in");
const { copyPrompt, PastePrompt } = await import("./_landing/paste-prompt");

const buttons = (html: string) => [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => ({ cls: m[1], text: m[2].replace(/<[^>]+>/g, "") }));

describe("sign-in buttons", () => {
  it("shows GitHub, Vercel and Google in that order with Vercel sign-in on, and no error state", () => {
    const html = renderToStaticMarkup(createElement(SignIn, { vercelEnabled: true }));
    const list = buttons(html);
    expect(list.map((b) => b.text)).toEqual(["Continue with GitHub", "Continue with Vercel", "Continue with Google"]);
    expect(list[0].cls).toContain(buttonStyles.primary);
    expect(list[1].cls).toContain(buttonStyles.secondary);
    expect(list[2].cls).toContain(buttonStyles.secondary);
    expect(html).not.toContain("text-red");
  });

  it("keeps the landing page's ink primary and large sizes on all three", () => {
    const list = buttons(renderToStaticMarkup(createElement(SignIn, { vercelEnabled: true, large: true, ink: true, inline: true })));
    expect(list.map((b) => b.text)).toEqual(["Continue with GitHub", "Continue with Vercel", "Continue with Google"]);
    expect(list[0].cls).toContain(buttonStyles.ink);
    for (const b of list) expect(b.cls).toContain("sm:h-11!");
  });
});

const { NavSignIn } = await import("./sign-in");

describe("D41: the landing block is GitHub plus Copy for your agent", () => {
  it("shows one large GitHub button beside the extra, and hides Google and Vercel behind one link", () => {
    const html = renderToStaticMarkup(createElement(SignIn, {
      vercelEnabled: true,
      large: true,
      ink: true,
      lead: true,
      extra: createElement("span", null, "Copy for your agent"),
      moreExtra: createElement("a", { href: "/api/connect/vercel/start?ref=h7" }, "Install on Vercel"),
    }));
    const list = buttons(html);
    expect(list.map((b) => b.text)).toEqual(["Continue with GitHub", "Other ways to sign in", "Continue with Vercel", "Continue with Google"]);
    expect(list[0].cls).toContain(buttonStyles.ink);
    expect(list[0].cls).toContain("sm:h-11!");
    expect(html).toContain("Copy for your agent");
    expect(html).toMatch(/aria-expanded="false"/);
    // Google and Vercel stay mounted (focus is kept) but sit in a hidden region until opened.
    const region = html.match(/<div id="([^"]+)" hidden=""[^>]*>(.*?)<\/div>/);
    expect(region).not.toBeNull();
    expect(region![2]).toContain("Continue with Google");
    expect(region![2]).toContain("Continue with Vercel");
    expect(region![2]).toContain("Install on Vercel");
    expect(html).toContain(`aria-controls="${region![1]}"`);
  });

  it("copies the prompt shown by the landing action", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const prompt = "Open the setup page";
    const result = await copyPrompt(prompt, writeText);
    expect(writeText).toHaveBeenCalledWith(prompt);
    expect(result).toBe("copied");
    const html = renderToStaticMarkup(createElement(PastePrompt, { prompt }));
    expect(html).toContain(`Copy this prompt for your coding agent: ${prompt}`);
  });

  it("puts a Get started link in the top bar when no provider was used here", () => {
    const html = renderToStaticMarkup(createElement(NavSignIn, { vercelEnabled: true }));
    expect(html).toContain('href="#sign-in"');
    expect(html).toContain(">Get started<");
  });
});
