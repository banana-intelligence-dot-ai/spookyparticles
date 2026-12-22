import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { JobPublicStatusView } from "./job-public-status";

const markdown = "[![spooky is watching](https://spookyparticles.com/b/badge_slug_1234567890AB.svg)](https://spookyparticles.com/s/page_slug_1234567890ABC)\nThis repo is haunted by [Spooky](https://spookyparticles.com) 👻. If a job dies, the ghost knows.";

it("shows an accessible switch and exact copyable Markdown only while on", () => {
  const on = renderToStaticMarkup(createElement(JobPublicStatusView, {
    jobName: "Nightly", status: { on: true, badgeUrl: "https://spookyparticles.com/b/badge_slug_1234567890AB.svg", statusPageUrl: "https://spookyparticles.com/s/page_slug_1234567890ABC", markdown }, busy: false, error: null, onFlip: vi.fn(),
  }));
  expect(on).toContain("Public status");
  expect(on).toContain("role=\"switch\"");
  expect(on).toContain("aria-checked=\"true\"");
  expect(on).toContain(markdown.replaceAll("&", "&amp;"));
  expect(on).toContain("whitespace-pre-wrap");
  expect(on).toContain("Copy README badge Markdown for Nightly");
  expect(on).toContain("href=\"https://spookyparticles.com/s/page_slug_1234567890ABC\"");
  expect(on).toContain("target=\"_blank\"");
  expect(on).toContain("rel=\"noopener\"");
  expect(on).toContain("aria-label=\"Open page: public status for Nightly\"");
  expect(on).toContain("inline-flex h-11 items-center");
  expect(on).toContain(">Open page</a>");

  const off = renderToStaticMarkup(createElement(JobPublicStatusView, {
    jobName: "Nightly", status: { on: false, badgeUrl: null, statusPageUrl: null, markdown: null }, busy: false, error: null, onFlip: vi.fn(),
  }));
  expect(off).toContain("aria-checked=\"false\"");
  expect(off).not.toContain("Copy README badge Markdown");
  expect(off).not.toContain("Open page");
  expect(off).not.toContain("spookyparticles.com/b/");

  const missingAddress = renderToStaticMarkup(createElement(JobPublicStatusView, {
    jobName: "Nightly", status: { on: true, badgeUrl: "https://spookyparticles.com/b/badge_slug_1234567890AB.svg", statusPageUrl: null, markdown }, busy: false, error: null, onFlip: vi.fn(),
  }));
  expect(missingAddress).not.toContain("Open page");
});
