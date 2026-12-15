/**
 * #106: setup.md has a path with no host: watch a URL or add a check-in, then the same verify.
 * #107: once setup is ready, a broken incident outranks an optional connection still syncing or errored.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { appUrl } = vi.hoisted(() => ({ appUrl: vi.fn(() => "https://spookyparticles.com") }));
vi.mock("@/lib/env", () => ({ appUrl }));

const { setupMarkdown } = await import("./setup-markdown");
const { NO_HOST_ANCHOR, nextSetupStep, setupStatus } = await import("./setup-status");
const { validateOutcomeInput } = await import("./probes");

/** GitHub-style heading anchors: lower case, punctuation dropped, spaces to hyphens. */
function anchors(markdown: string): Set<string> {
  const out = new Set<string>();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    const m = !fenced && /^#{1,6}\s+(.+?)\s*$/.exec(line);
    if (m) out.add(m[1].toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-"));
  }
  return out;
}

/** The fenced block under a numbered step of the no-host section. */
function section(md: string): string {
  const start = md.indexOf("## No host: watch a URL");
  return md.slice(start, md.indexOf("\n## ", start + 5));
}

describe("setup.md with no host", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("the next line for an account with nothing links to an anchor that exists in setup.md", () => {
    const status = setupStatus({ connections: [], incidents: { incidents: [] }, jobs: [], projects: { projects: [] } }, "https://spookyparticles.com");
    const link = /https:\/\/spookyparticles\.com\/setup\.md#([\w-]+)/.exec(status.next);
    expect(link?.[1]).toBe(NO_HOST_ANCHOR);
    expect(anchors(setupMarkdown()).has(NO_HOST_ANCHOR)).toBe(true);
  });

  it("branches inside the start steps and comes before Report back", () => {
    const md = setupMarkdown();
    const branch = md.indexOf("No host to connect? Skip to: watch a URL.");
    expect(branch).toBeGreaterThan(md.indexOf("1. Ask for a sign-in code"));
    expect(branch).toBeLessThan(md.indexOf("4. Ask your human"));
    expect(md.indexOf("## No host: watch a URL")).toBeLessThan(md.indexOf("## Report back"));
  });

  it("signs in with a code and no host step, makes a load-only page check and a check-in, and ends in verify", () => {
    const s = section(setupMarkdown());
    expect(s).toContain('with `"access":"write"` in the step 1 body');
    expect(s).toContain("They can skip **Install on GitHub** and **Connect Vercel**.");
    expect(s).toContain('"probe":{"url":"https://example.com/","page":{}}');
    expect(s).toContain("https://spookyparticles.com/api/v1/checkins | jq -r .job.pingUrl | gh secret set SPOOKY_PING_URL");
    expect(s).toContain("sh \"$HOME/.config/spooky/spooky.sh\" verify");
    expect(s).toContain("`PASS`");
    expect(s.indexOf('"page":{}')).toBeLessThan(s.indexOf("sh \"$HOME/.config/spooky/spooky.sh\" verify"));
    expect(s.indexOf('"periodMinutes":1440')).toBeLessThan(s.indexOf("sh \"$HOME/.config/spooky/spooky.sh\" verify"));
  });

  it("the page check body in setup.md passes the real validator", () => {
    const body = /-d '(\{"name":"Home page".+?\})'/.exec(section(setupMarkdown()));
    const parsed = JSON.parse(body![1]);
    expect(() => validateOutcomeInput(parsed.schedule, parsed.timeZone, parsed.probe)).not.toThrow();
  });

  it("the probe reference shows an empty page as the simplest page check", () => {
    const md = setupMarkdown();
    const ref = md.slice(md.indexOf("## Watch the result, not just the run"));
    expect(ref).toContain("The simplest page check is an empty `page`.");
    expect(ref).toContain('"probe":{"url":"https://example.com/","page":{}}');
  });

  it("uses no em or en dashes and no banned claims in the new section", () => {
    const s = section(setupMarkdown());
    expect(s).not.toMatch(/[–—]/);
    expect(s).not.toMatch(/self-healing|fixes itself|24\/7/i);
  });
});

describe("#107: next line once setup is ready", () => {
  const connect = "https://spooky.example/app";
  const broken = "2 broken now. Read them with: sh ~/.config/spooky/spooky.sh problems";

  it("a broken incident outranks an optional GitHub connection still syncing or errored", () => {
    expect(nextSetupStep("syncing", "synced", 2, connect)).toBe(broken);
    expect(nextSetupStep("errored", "synced", 2, connect)).toBe(broken);
    expect(nextSetupStep("syncing", "missing", 2, connect, 1)).toBe(broken);
    expect(nextSetupStep("errored", "missing", 2, connect, 1)).toBe(broken);
  });

  it("through setupStatus: ready with a watched job, GitHub syncing, one incident", () => {
    const status = setupStatus({
      connections: [{ provider: "github", status: "active", sync: { phase: "search", finishedAt: null } }],
      incidents: { incidents: [{ kind: "checkin_down" }] },
      jobs: [{ status: "down", watched: true }],
      projects: { projects: [] },
    }, "https://spooky.example");
    expect(status.ready).toBe(true);
    expect(status.github).toBe("syncing");
    expect(status.next).toBe("1 broken now. Read them with: sh ~/.config/spooky/spooky.sh problems");
  });

  it("regression guard: before setup is ready, a syncing host still says the read is running", () => {
    expect(nextSetupStep("missing", "syncing", 2, connect)).toBe("First read is running. This takes a minute or two.");
    expect(nextSetupStep("syncing", "synced", 0, connect)).toBe("First read is running. This takes a minute or two.");
  });
});

describe("#105: the API docs show the simplest page check", () => {
  it("POST and PATCH /api/v1/checkins describe probe with an empty page", async () => {
    const { openApiDocument } = await import("./discovery/openapi");
    const doc = JSON.parse(JSON.stringify(openApiDocument));
    for (const op of [doc.paths["/api/v1/checkins"].post, doc.paths["/api/v1/checkins/{id}"].patch]) {
      const probe = op.requestBody.content["application/json"].schema.properties.probe;
      expect(probe.description).toContain('{"url":"https://your-site.test/","page":{}}');
      expect(probe.description).toContain("200 over https with no redirect");
    }
  });
});
