import { describe, expect, it } from "vitest";
import { FIGURE_IDS, splitAnswer } from "./answer-figure";

describe("answer front matter", () => {
  it("has three figures today", () => {
    expect(FIGURE_IDS).toEqual(["missed-run", "ping-outcomes", "skip-guard"]);
  });
  it("reads the figure and strips the front matter", () => {
    const { markdown, figure } = splitAnswer("---\nfigure: missed-run\n---\n# T\n\nIntro.\n");
    expect(markdown).toBe("# T\n\nIntro.\n");
    expect(figure).not.toBeNull();
  });
  it("leaves a file without front matter alone", () => {
    expect(splitAnswer("# T\n\nIntro.\n")).toEqual({ markdown: "# T\n\nIntro.\n", figure: null });
  });
  it("fails loudly on a typo", () => {
    expect(() => splitAnswer("---\nfigure: nope\n---\n# T\n")).toThrow(/figure must be one of/);
    expect(() => splitAnswer("---\nfigur: missed-run\n---\n# T\n")).toThrow(/unknown line/);
  });
});
