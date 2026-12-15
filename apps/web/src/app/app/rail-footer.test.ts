import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RailView } from "./rail";

describe("the app rail footer", () => {
  const html = renderToStaticMarkup(createElement(RailView, { pathname: "/app", email: "a@b.co", onSignOut: () => {} }));

  it("carries the account row and the three legal links, with no marketing links", () => {
    expect(html).toContain(">a@b.co<");
    expect(html).toContain(">Sign out<");
    for (const label of [">Privacy<", ">Terms<", ">Security<"]) expect(html).toContain(label);
    expect(html).not.toMatch(/x\.com|github\.com|A Banana Intelligence product|Agent skills/);
  });
});
