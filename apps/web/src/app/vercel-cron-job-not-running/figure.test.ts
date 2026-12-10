import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ vercelIntegrationConfig: () => null }));
vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));
vi.mock("@/app/docs/code-block", () => ({ CodeBlock: ({ text }: { text: string }) => createElement("pre", null, text) }));

import Page from "./page";

describe("/vercel-cron-job-not-running missed-run figure", () => {
  const html = renderToStaticMarkup(createElement(Page)).replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
  it("sits under the intro and above the first section, once, labelled Example", () => {
    expect(html.match(/<figure/g)).toHaveLength(1);
    expect(html.indexOf("A Vercel cron job that doesn")).toBeLessThan(html.indexOf("<figure"));
    expect(html.indexOf("<figure")).toBeLessThan(html.indexOf("Why is my Vercel cron job not running?"));
    expect(html).toContain("Example: a missed run");
    expect(html).toContain("The 09:45 run is missing");
  });
  it("hands the raw file to the shared reader, which reads the front matter", () => {
    const page = readFileSync(path.join(__dirname, "page.tsx"), "utf8");
    expect(page).not.toContain("splitAnswer");
    expect(page).toContain("markdown={answer}");
  });
  it("does not print the front matter", () => {
    expect(html).not.toContain("figure: missed-run");
  });
});
