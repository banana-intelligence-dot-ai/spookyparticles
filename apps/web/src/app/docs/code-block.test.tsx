import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("./copy-code", () => ({
  CopyCode: ({ value }: { value: string }) => createElement("button", { "data-copy": value }),
}));
import { CodeBlock } from "./code-block";

function decode(s: string) {
  return s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function render(text: string) {
  return renderToStaticMarkup(createElement(CodeBlock, { text }));
}
/** The text inside <code>, tags stripped: what the page shows. */
function renderedText(html: string) {
  const inner = html.slice(html.indexOf("<code>") + 6, html.indexOf("</code>"));
  return decode(inner.replace(/<[^>]+>/g, ""));
}
/** The payload handed to the copy button. */
function copyPayload(text: string) {
  const m = render(text).match(/data-copy="([^"]*)"/);
  return m ? decode(m[1]) : undefined;
}

const long = "ping-line https://api.example.com/ping/" + "a1b2c3d4".repeat(24);
const yaml = 'jobs:\n  check:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "' + "x".repeat(120) + '"\n\ttabbed: yes\n\n  last: 1';

describe("CodeBlock", () => {
  it("copy payload is the source byte for byte", () => {
    expect(long.length).toBeGreaterThan(200);
    expect(copyPayload(long)).toBe(long);
    expect(copyPayload(yaml)).toBe(yaml);
    expect(copyPayload(yaml + "\n")).toBe(yaml + "\n");
  });

  it("rendered text equals the source, newlines and indentation included", () => {
    expect(renderedText(render(long))).toBe(long);
    expect(renderedText(render(yaml))).toBe(yaml);
    expect(renderedText(render(yaml + "\n"))).toBe(yaml + "\n");
  });

  it("wraps with pre-wrap, anywhere-breaks and a per-line hanging indent", () => {
    const html = render("a\n    b");
    expect(html).toContain("whitespace-pre-wrap");
    expect(html).toContain("overflow-wrap:anywhere");
    expect(html).not.toContain("overflow-x-auto");
    expect(html).toContain("tab-size:2");
    expect(html).not.toContain("block\"");
    expect(html).toContain("padding-left:2ch;text-indent:-2ch");
    expect(html).toContain("padding-left:6ch;text-indent:-6ch");
  });
});

describe("CodeBlock mark", () => {
  const src = "a\n  perform net.http_get(x);\nb";
  const marked = renderToStaticMarkup(createElement(CodeBlock, { text: src, mark: "perform net.http_get" }));

  it("styles only the lines that contain the mark, with tokens", () => {
    expect(marked.match(/data-mark=""/g)).toHaveLength(1);
    expect(marked).toContain("inset 2px 0 0 var(--accent)");
    expect(render(src)).not.toContain("data-mark");
  });

  it("leaves the shown text and the copy payload as the source, byte for byte", () => {
    expect(renderedText(marked)).toBe(src);
    expect(decode(marked.match(/data-copy="([^"]*)"/)![1])).toBe(src);
  });
});

