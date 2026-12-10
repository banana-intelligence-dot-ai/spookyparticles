import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: unknown; href: string }) => createElement("a", { href }, children as never) }));

import { LegalPage } from "./legal-page";

describe("LegalPage", () => {
  const md = "# Title\n\nIntro line.\n\n## Next\n\nBody.\n";
  it("passes afterIntro down, under the intro", () => {
    const html = renderToStaticMarkup(createElement(LegalPage, { markdown: md, afterIntro: createElement("figure", { id: "f" }) }));
    expect(html.indexOf("Intro line.")).toBeLessThan(html.indexOf('id="f"'));
  });
  it("draws no figure without one", () => {
    expect(renderToStaticMarkup(createElement(LegalPage, { markdown: md }))).not.toContain("<figure");
  });
});
