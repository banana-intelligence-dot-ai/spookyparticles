import { expect, it } from "vitest";
import { pingsLine } from "./claim-checkin";

it("claim view pluralises pings", () => {
  expect(pingsLine(0)).toBe("No pings yet.");
  expect(pingsLine(1)).toBe("1 ping so far.");
  expect(pingsLine(2)).toBe("2 pings so far.");
});
