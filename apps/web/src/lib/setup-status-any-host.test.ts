/** #90 Part 2: setup is ready with one watched job or one connected host. GitHub never blocks it. */
import { describe, expect, it } from "vitest";
import { setupStatus } from "./setup-status";

const ORIGIN = "https://spooky.example";
const synced = (provider: string) => ({ provider, status: "active", sync: { phase: "done", finishedAt: "now" } });
const status = (connections: ReturnType<typeof synced>[], jobs: { status: string; watched?: boolean }[]) =>
  setupStatus({ connections, incidents: { incidents: [] }, jobs, projects: { projects: [] } }, ORIGIN);

describe("setup ready with any host, or none", () => {
  it("is ready with one watched job and no connections", () => {
    const s = status([], [{ status: "up", watched: true }]);
    expect(s.ready).toBe(true);
    expect(s.next).not.toContain("Connect");
  });

  it("is ready with Vercel only, no GitHub and no jobs", () => {
    const s = status([synced("vercel")], []);
    expect(s.ready).toBe(true);
    expect(s.next).toBe("All clear. Turn on agent alerts next: sh ~/.config/spooky/spooky.sh alerts");
  });

  it("is not ready with nothing at all, and says to connect a host or add a check-in with an agent", () => {
    const s = status([], []);
    expect(s.ready).toBe(false);
    expect(s.next).toBe(`Connect a host at ${ORIGIN}/app, or add a check-in with your agent: ${ORIGIN}/setup.md#no-host-watch-a-url`);
  });

  it("is not ready with GitHub alone: GitHub is for the fixer, not a host", () => {
    expect(status([synced("github")], []).ready).toBe(false);
  });

  it("never counts a job that is not watched", () => {
    expect(status([], [{ status: "paused", watched: false }]).ready).toBe(false);
  });

  it("GitHub missing never blocks ready", () => {
    for (const s of [status([synced("vercel")], []), status([], [{ status: "up", watched: true }])]) {
      expect(s.github).toBe("missing");
      expect(s.ready).toBe(true);
    }
  });
});
