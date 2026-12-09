import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const config = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/lib/env", () => ({ vercelIntegrationConfig: () => config.enabled ? { slug: "test" } : null }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
vi.mock("@/app/docs/code-block", () => ({ CodeBlock: ({ text }: { text: string }) => createElement("pre", null, text) }));

import Page from "./page";

describe("Vercel cron answer install action", () => {
  it("shows the h7 install action when configured and keeps the answer unchanged without configuration", () => {
    config.enabled = true;
    const html = renderToStaticMarkup(createElement(Page)).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
    expect(html.match(/href="\/api\/connect\/vercel\/start\?ref=h7"/g)).toHaveLength(2);
    expect(html.indexOf("Vercel cron job not running: causes and how to get alerted")).toBeLessThan(html.indexOf("Watches every cron in your Vercel projects."));
    expect(html.indexOf("Watches every cron in your Vercel projects.")).toBeLessThan(html.indexOf("Why is my Vercel cron job not running?"));
    expect(html.lastIndexOf("Install on Vercel")).toBeLessThan(html.indexOf("Paste this into your coding agent:"));
    config.enabled = false;
    const unconfigured = renderToStaticMarkup(createElement(Page));
    expect(unconfigured).not.toContain("Install on Vercel");
    expect(unconfigured).toContain("Paste this into your coding agent:");
  });
});
