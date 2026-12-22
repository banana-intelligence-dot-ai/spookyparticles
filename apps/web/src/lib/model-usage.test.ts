import { afterEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";

vi.mock("@/db", async (original) => ({ ...await original<typeof import("@/db")>(), getDb: vi.fn() }));

import { assertModelBudget, ModelBudgetExceeded } from "./model-usage";

function budgetDb(user: { cents: number; helpCents: number }, day: { cents: number; helpCents: number }) {
  const rows = [[user], [day]];
  const selections: Record<string, unknown>[] = [];
  const db = {
    select: (selection: Record<string, unknown>) => {
      selections.push(selection);
      return { from: () => ({ where: async () => rows.shift() ?? [] }) };
    },
  };
  vi.mocked(getDb).mockReturnValue(db as never);
  return selections;
}

afterEach(() => vi.unstubAllEnvs());

describe("assertModelBudget", () => {
  it("reserves half the user cap for non-help model calls", async () => {
    vi.stubEnv("SP_MODEL_CAP_USER_CENTS", "100");
    vi.stubEnv("SP_MODEL_CAP_DAY_CENTS", "1000");
    const selections = budgetDb({ cents: 50, helpCents: 50 }, { cents: 50, helpCents: 50 });

    await expect(assertModelBudget("me", "help")).rejects.toEqual(new ModelBudgetExceeded("user"));
    budgetDb({ cents: 50, helpCents: 50 }, { cents: 50, helpCents: 50 });
    await expect(assertModelBudget("me")).resolves.toBeUndefined();
    expect(selections).toHaveLength(2);
    expect(selections.every((selection) => "helpCents" in selection)).toBe(true);
  });

  it("reserves half the day cap for non-help model calls", async () => {
    vi.stubEnv("SP_MODEL_CAP_USER_CENTS", "1000");
    vi.stubEnv("SP_MODEL_CAP_DAY_CENTS", "100");
    budgetDb({ cents: 50, helpCents: 50 }, { cents: 50, helpCents: 50 });

    await expect(assertModelBudget("me", "help")).rejects.toEqual(new ModelBudgetExceeded("day"));
    budgetDb({ cents: 50, helpCents: 50 }, { cents: 50, helpCents: 50 });
    await expect(assertModelBudget("me")).resolves.toBeUndefined();
  });

  it("allows help when receipt spending is above half with no help spending", async () => {
    vi.stubEnv("SP_MODEL_CAP_USER_CENTS", "100");
    vi.stubEnv("SP_MODEL_CAP_DAY_CENTS", "100");
    budgetDb({ cents: 60, helpCents: 0 }, { cents: 60, helpCents: 0 });

    await expect(assertModelBudget("me", "help")).resolves.toBeUndefined();
  });

  it("refuses both help and receipts when total spending reaches the cap", async () => {
    vi.stubEnv("SP_MODEL_CAP_USER_CENTS", "100");
    vi.stubEnv("SP_MODEL_CAP_DAY_CENTS", "1000");
    budgetDb({ cents: 100, helpCents: 0 }, { cents: 100, helpCents: 0 });
    await expect(assertModelBudget("me", "help")).rejects.toEqual(new ModelBudgetExceeded("user"));
    budgetDb({ cents: 100, helpCents: 0 }, { cents: 100, helpCents: 0 });
    await expect(assertModelBudget("me")).rejects.toEqual(new ModelBudgetExceeded("user"));
  });
});
