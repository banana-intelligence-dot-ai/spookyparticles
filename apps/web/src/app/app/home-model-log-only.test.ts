import { expect, it } from "vitest";
import { extraNeeds, type JobRow } from "./home-model";
import type { Project } from "./project-model";

const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

const project = {
  id: "p1", name: "me/web", url: null, private: true, defaultBranch: "main", status: "active", lastPushAt: ago(2), health: "ok",
  deployments: [{ environment: "production", state: "success", url: "https://web.example", at: ago(1), provider: "vercel" }],
  monthlyCents: null, currency: null, subscriptions: [], notices: [],
} as unknown as Project;

const down = (id: string, alertMode: "normal" | "log_only"): JobRow => ({
  id, name: `${id} backup`, project: "me/web", status: "down", lastPingAt: ago(3), lastPingKind: "fail", lastNote: "exit 1", periodMinutes: 60, missCount: 0, alertMode,
});

it("a down log_only job is not in the project's Open list; the down normal job is", () => {
  const items = extraNeeds(project, { catches: [], jobs: [down("logged", "log_only"), down("alerting", "normal")], claims: [], now: NOW, detailsHref: "/app/projects/me/web/details" });
  expect(items.map((i) => i.id)).toEqual(["job-alerting"]);
});
