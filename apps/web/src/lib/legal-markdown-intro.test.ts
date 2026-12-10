import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LegalDocument } from "./legal-markdown";

const md = "# Title\n\nIntro line.\n\n## Next\n\nBody line.\n";
const fig = createElement("figure", { id: "f" });

describe("LegalDocument afterIntro", () => {
  it("sits after the first paragraph under the title, before the first section", () => {
    const html = renderToStaticMarkup(createElement(LegalDocument, { markdown: md, afterIntro: fig }));
    expect(html.indexOf("Intro line.")).toBeLessThan(html.indexOf('id="f"'));
    expect(html.indexOf('id="f"')).toBeLessThan(html.indexOf("Next"));
    expect(html.match(/id="f"/g)).toHaveLength(1);
  });
  it("renders the same document as before when there is none", () => {
    expect(renderToStaticMarkup(createElement(LegalDocument, { markdown: md }))).toBe(
      renderToStaticMarkup(createElement(LegalDocument, { markdown: md, afterIntro: null })),
    );
  });
});
