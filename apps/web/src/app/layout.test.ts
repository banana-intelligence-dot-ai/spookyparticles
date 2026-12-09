import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("geist/font/mono", () => ({ GeistMono: { variable: "geist-mono" } }));
vi.mock("geist/font/sans", () => ({ GeistSans: { variable: "geist-sans" } }));
vi.mock("@/lib/analytics/client", () => ({
  AnalyticsProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/lib/analytics/vercel", () => ({ VercelAnalytics: () => null }));

import RootLayout from "./layout";

describe("the root layout", () => {
  it("marks JavaScript support with a plain pre-paint script in the document head", () => {
    const html = renderToStaticMarkup(createElement(RootLayout, {
      children: createElement("main"),
      params: Promise.resolve({}),
    }));
    const head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1];

    expect(head).toBe('<script>document.documentElement.classList.add("js")</script>');
    expect(head).not.toContain("__next_s");
    expect(html.indexOf("<head>")).toBeLessThan(html.indexOf("<body"));
  });
});
