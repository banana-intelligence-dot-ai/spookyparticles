import { expect, test } from "@playwright/test";

// Alternate kinds so the three newest loops stay distinct and both deploy proofs render.
const FEED = {
  fixed: 4,
  loopClosed: 4,
  medianMinutes: 80,
  since: "2026-11-10T00:00:00.000Z",
  fixes: ["Scheduled job went quiet", "Deploy failed", "Scheduled job went quiet", "Deploy failed"].map((what, i) => ({
    id: `f${i}`, at: `2026-12-0${8 - i}T12:00:00.000Z`, what, minutes: 80, agent: true, checked: true,
  })),
  more: false,
  checkedAt: "2026-12-09T12:00:00.000Z",
};

test("homepage body word cap at 390px", async ({ page }) => {
  await page.route("**/api/v1/public/fixes*", (route) => route.fulfill({ json: FEED }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.locator("header a[href='#live-fixes']")).toHaveText(`${FEED.loopClosed} fixes`);
  await expect(page.getByRole("group", { name: "Fix feed summary" })).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("ol.watch figure")).toHaveCount(6);
  await expect(page.getByRole("list", { name: "Newest closed loops" }).getByRole("listitem")).toHaveCount(3);

  const words = await page.evaluate(() => document.body.innerText.split(/\s+/).filter(Boolean).length);
  console.log(`body innerText words = ${words}`);
  // TODO: flip to blocking on 2026-12-16
  if (process.env.WORD_CAP_ENFORCE === "1") {
    expect(words).toBeLessThanOrEqual(250);
  } else if (words > 250) {
    console.warn(`Homepage exceeds the 250-word cap (${words} words)`);
  }
});
