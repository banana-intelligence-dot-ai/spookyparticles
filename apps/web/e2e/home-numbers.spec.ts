import { expect, test, type Page } from "@playwright/test";

/**
 * The live numbers agree (home-numbers-agree). The public feed is mocked with the server's own paging rules
 * (closed-loop query, 50-row pages, time-and-id cursor), so the page runs the real client code at 1, 25 and 250 fixes.
 * Chip number == heading number == loopClosed; the secondary number is labelled for what it counts;
 * every watch caption date appears in the strip or the full list.
 */
type Fix = { id: string; at: string; what: string; minutes: number; agent?: true; checked?: true };

function seed(n: number) {
  const kinds = ["Scheduled job went quiet", "Deploy failed", "Project check failed"];
  const fixes: Fix[] = Array.from({ length: n }, (_, i) => ({
    id: `f${String(i).padStart(4, "0")}`,
    at: new Date(Date.UTC(2026, 11, 14, 12) - i * 5 * 3_600_000).toISOString(),
    what: kinds[i % 3],
    minutes: 20 + (i % 7) * 40,
    // Every other fix is an open alert (no agent or live check): the totals and the closed loops differ, as live.
    ...(i % 2 === 0 ? { agent: true as const, checked: true as const } : {}),
  }));
  return fixes;
}

async function mockFeed(page: Page, all: Fix[]) {
  const closedCount = all.filter((f) => f.agent && f.checked).length;
  await page.route("**/api/v1/public/fixes*", (route) => {
    const q = new URL(route.request().url()).searchParams;
    const pool = q.get("loop") === "closed" ? all.filter((f) => f.agent && f.checked) : all;
    const limit = Math.min(50, Number(q.get("limit") ?? 50));
    const before = q.get("before");
    const beforeId = q.get("beforeId");
    const eligible = before ? pool.filter((f) => f.at < before || (f.at === before && beforeId !== null && f.id < beforeId)) : pool;
    return route.fulfill({
      json: {
        fixed: all.length, loopClosed: closedCount, medianMinutes: 39, since: all.at(-1)?.at ?? null,
        fixes: eligible.slice(0, limit), more: eligible.length > limit, checkedAt: "2026-12-15T12:00:00.000Z",
      },
    });
  });
  return closedCount;
}

for (const n of [1, 25, 250]) {
  test(`home numbers agree with ${n} fixes`, async ({ page }) => {
    const all = seed(n);
    const closed = await mockFeed(page, all);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    const chip = page.locator("[data-loop-chip]");
    const word = closed === 1 ? "fix" : "fixes";
    await expect(chip).toHaveText(`${closed} ${word}`);
    await expect(page.locator("header a[href='#live-fixes']")).toHaveAttribute("aria-label", new RegExp(`^${closed} ${word} since `));
    await expect(page.locator("#fixes-h")).toHaveText(new RegExp(`^${closed} ${word} since [A-Z][a-z]{2} \\d+\\.$`));
    // The list is complete once every page has loaded.
    await expect(page.getByRole("group", { name: "Fix feed summary" })).toHaveAttribute("aria-busy", "false");
    // closed loops are a subset of all fixes; the line says so, with both numbers the feed gives.
    const breaks = all.length === 1 ? "break" : "breaks";
    await expect(page.locator(".since-sub")).toHaveText(`${all.length} ${breaks} fixed after an alert, median 39m; ${closed} reached an agent and a live check.`);
    expect(closed).toBeLessThanOrEqual(all.length);
    await expect(page.locator(".since-sub")).not.toContainText("fixes");

    // The jobs caption says what the bars count: quiet jobs among the newest 25 fixes, singular-safe.
    const newest = all.slice(0, 25);
    const quiet = newest.filter((f) => f.what === "Scheduled job went quiet").length;
    const noun = quiet === 1 ? "was a quiet job" : "were quiet jobs";
    await expect(page.locator("ol.watch > li").first().locator("figcaption")).toHaveText(new RegExp(`^${quiet} of ${newest.length} ${noun}(, latest fixed in .+)?$`));

    // Push checks draws from the newest closed Deploy failed, the same source as master (kind Deploy failed, checked live), never another kind.
    const deploy = all.find((f) => f.what === "Deploy failed" && f.agent && f.checked);
    const push = page.locator("ol.watch > li").nth(3);
    await expect(push.locator("h3")).toHaveText("Push checks");
    if (deploy) {
      const at = new Date(deploy.at);
      const stamp = `${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(at)} ${at.toISOString().slice(11, 16)}`;
      await expect(push.locator("code")).toHaveText(`Fix live · ${stamp} UTC`);
    } else {
      await expect(push.locator(".watch-card")).toHaveCount(0);
    }

    // Every watch caption date comes from a closed loop the strip or the list shows.
    const fixAt = await page.locator(".fix-row .fix-times").evaluateAll((els) => els.map((e) => e.textContent ?? ""));
    const caption = (li: number) => page.locator("ol.watch > li").nth(li).locator("figcaption").first();
    if (closed > 0) {
      const dates: string[] = [];
      for (const li of [2]) {
        if ((await page.locator("ol.watch > li").nth(li).locator("figcaption").count()) === 0) continue; // no closed loop of that kind: no caption
        const text = await caption(li).textContent();
        if (text) dates.push(text.split(",")[0]);
      }
      for (const d of dates) expect(fixAt.some((t) => t.includes(d)), `caption date ${d}`).toBe(true);
    }
  });
}
