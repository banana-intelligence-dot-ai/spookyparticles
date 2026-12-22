import { describe, expect, it } from "vitest";
import { costCents, tokenValueUsd, tokenValueUsdForModels } from "./pricing";

describe("costCents", () => {
  it("charges for cache writes and preserves the cost when they are absent", () => {
    expect(costCents({ model: "claude-sonnet-5-5", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 10_000 })).toBe(3);
    expect(costCents({ model: "claude-sonnet-5-5", inputTokens: 10_000, outputTokens: 1_000, cacheReadTokens: 0 })).toBe(3);
  });

  it("prices all three token classes for each model", () => {
    expect(costCents({ model: "claude-haiku-5-5", inputTokens: 50_000, outputTokens: 100_000, cacheReadTokens: 50_000 })).toBe(6);
    expect(costCents({ model: "claude-sonnet-5-5", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000 })).toBe(121);
    expect(costCents({ model: "claude-opus-5-5", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000 })).toBe(242);
  });

  it("rounds a nonzero call up and charges unknown models at the highest rate", () => {
    expect(costCents({ model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 0, cacheReadTokens: 0 })).toBe(1);
    expect(costCents({ model: "unknown", inputTokens: 0, outputTokens: 100_000, cacheReadTokens: 0 })).toBe(200);
    expect(costCents({ model: "unknown", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 })).toBe(0);
  });

  it("uses Haiku's long-context rate over 100,000 prompt tokens", () => {
    expect(costCents({ model: "claude-haiku-5-5", inputTokens: 100_001, outputTokens: 10_000, cacheReadTokens: 0 })).toBe(8);
    expect(costCents({ model: "claude-haiku-5-5", inputTokens: 90_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 10_001 })).toBe(6);
  });
});

describe("tokenValueUsd", () => {
  it("prices cache reads and writes separately without rounding up to a cent", () => {
    expect(tokenValueUsd({ model: "claude-opus-5-5", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 100_000 })).toBe(2.92);
  });

  it("does not guess a dollar value for a model outside the price table", () => {
    expect(tokenValueUsd({ model: "gpt-5.6-sol", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 0 })).toBeNull();
  });

  it("sums known models separately and treats unknown models as no value", () => {
    expect(tokenValueUsdForModels([
      { model: "claude-haiku-5-5", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 100_000 },
      { model: "claude-opus-5-5", inputTokens: 0, outputTokens: 200_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { model: "future-model", inputTokens: 100_000, outputTokens: 100_000, cacheReadTokens: 100_000, cacheWriteTokens: 100_000 },
    ])).toBe(4.3675);
    expect(tokenValueUsdForModels([{ model: "future-model", inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 }])).toBeNull();
  });
});
