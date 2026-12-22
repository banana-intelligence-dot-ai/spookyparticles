import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NetlifyConnect } from "./netlify-connect";

it("masks the Netlify token input and disables autocomplete", () => {
  const html = renderToStaticMarkup(createElement(NetlifyConnect, {
    open: true,
    onConnected: () => {},
    onClose: () => {},
  }));

  expect(html).toMatch(/<input(?=[^>]*\btype="password")(?=[^>]*\bautocomplete="off")[^>]*>/i);
});
