import type { ModelUsage } from "./claude";

/** USD per million tokens. Source: https://platform.claude.com/docs/en/about-claude/pricing (2026-11-03). */
const PRICES = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.50 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.20, cacheWrite: 5 },
} as const;
const HAIKU_LONG_CONTEXT = { input: 0.50, output: 2.50, cacheRead: 0.05, cacheWrite: 0.625 };

function priceFor(model: string, longContext: boolean) {
  if (model.startsWith("claude-haiku-5-5")) return longContext ? HAIKU_LONG_CONTEXT : PRICES["claude-haiku-5-5"];
  if (model.startsWith("claude-sonnet-5-5")) return PRICES["claude-sonnet-5-5"];
  if (model.startsWith("claude-opus-5-5")) return PRICES["claude-opus-5-5"];
  return null;
}

/** Round each call up to a cent so a small call cannot silently bypass a cap. */
export function costCents(usage: ModelUsage): number {
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
  const price = priceFor(usage.model, usage.inputTokens + usage.cacheReadTokens + cacheWriteTokens > 100_000) ?? PRICES["claude-opus-5-5"];
  return Math.ceil((usage.inputTokens * price.input + usage.outputTokens * price.output + usage.cacheReadTokens * price.cacheRead + cacheWriteTokens * price.cacheWrite) / 10_000);
}

/** API-rate value in dollars for usage recovered from an agent session log. */
export function tokenValueUsd(usage: ModelUsage & { cacheWriteTokens: number }): number | null {
  const price = priceFor(usage.model, usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 100_000);
  if (!price) return null;
  const value = (
    usage.inputTokens * price.input
    + usage.outputTokens * price.output
    + usage.cacheReadTokens * price.cacheRead
    + usage.cacheWriteTokens * price.cacheWrite
  ) / 1_000_000;
  return Number(value.toFixed(8));
}

/** Sum known model values independently; unknown models contribute no guessed value. */
export function tokenValueUsdForModels(usages: (ModelUsage & { cacheWriteTokens: number })[]): number | null {
  let value = 0;
  let known = false;
  for (const usage of usages) {
    const modelValue = tokenValueUsd(usage);
    if (modelValue === null) continue;
    known = true;
    value += modelValue;
  }
  return known ? Number(value.toFixed(8)) : null;
}
