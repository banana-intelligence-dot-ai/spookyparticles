import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NETLIFY_DISCONNECT_COPY, NetlifyConnect } from "./netlify-connect";

it("Netlify connect says the token is full-access and Spooky only sends GET to the three allowlisted endpoints", () => {
  const html = renderToStaticMarkup(createElement(NetlifyConnect, {
    open: true,
    onConnected: () => {},
    onClose: () => {},
  }));
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  expect(text).toMatch(/personal access token/i);
  expect(text).toMatch(/full.access/i);
  expect(text).toMatch(/only sends GET requests/i);
  for (const endpoint of [
    "GET /api/v1/accounts",
    "GET /api/v1/sites",
    "GET /api/v1/sites/{site_id}/deploys",
  ]) expect(text).toContain(endpoint);
  expect(text).not.toContain("GET /api/v1/user");
  expect(text).not.toMatch(/[\u2013\u2014]/u);
  expect(NETLIFY_DISCONNECT_COPY).toMatch(/Netlify/i);
});
