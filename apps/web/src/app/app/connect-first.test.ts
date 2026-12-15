import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectFirst } from "./connect-first";

describe("ConnectFirst", () => {
  it("installs with its own ref, and offers the token link", () => {
    const html = renderToStaticMarkup(createElement(ConnectFirst));
    expect(html).toContain('href="/api/connect/vercel/start?ref=cf1"');
    expect(html).toContain('href="/app/settings?vercel=open#vercel"');
    expect(html).toContain("Spooky watches your Vercel crons and deploys.");
  });
});
