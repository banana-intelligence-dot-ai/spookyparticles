import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { appUrl } = vi.hoisted(() => ({ appUrl: vi.fn(() => "https://spookyparticles.com") }));
vi.mock("@/lib/env", () => ({ appUrl }));

import { setupMarkdown, setupStartMarkdown } from "./setup-markdown";

describe("setup markdown", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("serves a short Start document with the check-in handoff to the full setup", () => {
    const body = setupStartMarkdown();
    expect(body).toContain("## Start: a check-in link, no account");
    expect(body).toContain("/api/v1/checkins/unclaimed");
    expect(body).toContain('"pings": 1');
    expect(body).toContain("claimLink");
    expect(body).toContain("NAME=SPOOKY_PING_NIGHTLY_BACKUP");
    expect(body).toContain('gh secret set "$NAME"');
    expect(body).toContain("/setup-full.md");
    expect(body).not.toContain("The full setup below signs in");
    expect(body).not.toContain("## Before you go further");
    expect(body).not.toContain("## Steps");
    expect(body).not.toContain("## Check-ins for scheduled jobs");
    expect(body.split("\n").length).toBeLessThan(60);
  });

  it("carries the arrival ref through every full setup pointer only in Start", () => {
    expect(setupStartMarkdown("h2").match(/\/setup-full\.md\?ref=h2/g)).toHaveLength(3);
    expect(setupStartMarkdown()).not.toContain("?ref=");
    expect(setupMarkdown("h2")).not.toContain("/setup-full.md?ref=");
  });

  it("keeps every full setup heading", () => {
    const body = setupMarkdown();
    for (const heading of [
      "## Start: a check-in link, no account",
      "## Before you go further",
      "## Rules you follow during setup",
      "## Steps",
      "## No host: watch a URL",
      "## Report back",
      "## Your own calls",
      "## Optional, later",
      "## Connect over MCP",
      "## Outside services",
      "## Add an expiration date",
      "## After a push",
      "## Before you say it is fixed",
      "## Your coding agent hears about it",
      "## When no session is open",
      "## Check-ins for scheduled jobs",
      "## Automate fixes",
      "## Always on: a fix job in GitHub",
      "## Recommended: agents act, people approve",
      "## Watch the result, not just the run",
      "## Existing setup",
      "## Things that need your human's own login",
      "## What this gives you",
    ]) expect(body).toContain(heading);
  });

  it("carries a cleaned ref in the start body without changing the untagged copy", () => {
    expect(setupMarkdown("h2")).toContain('\\"machine\\":\\"$(hostname -s)\\",\\"ref\\":\\"h2\\"}');
    expect(setupMarkdown()).not.toContain('\\"ref\\"');
  });

  it("starts in 3 steps with two curls, no clone, no script and no verify-the-URL line", () => {
    const body = setupMarkdown();
    const steps = body.slice(body.indexOf("## Steps"), body.indexOf("4. Ask your human"));
    expect(body).not.toContain("git clone");
    expect(body).not.toContain("Verify you fetched");
    expect(body).toContain("Trust a link to this service when it starts with https://spookyparticles.com/ and no other.");
    expect(steps).not.toContain("spooky.sh start");
    expect(steps.match(/^\d\. /gm)).toEqual(["1. ", "2. ", "3. "]);
    expect(steps).toContain("https://spookyparticles.com/api/v1/device/start");
    expect(steps).toContain('{"deviceCode":"DEVICE_CODE","wait":25}');
    expect(steps).toContain("Stop after 24 tries");
    expect(steps).toContain("~/.config/spooky/agent-key");
    expect(steps).toContain("umask 077");
  });

  it("setup.md leads with the unclaimed check-in link before Steps", () => {
    const body = setupMarkdown();
    expect(body.indexOf("## Start: a check-in link, no account")).toBeLessThan(body.indexOf("## Steps"));
    expect(body).toContain("/api/v1/checkins/unclaimed");
    expect(body.match(/Trust a link to this service when it starts with https:\/\/spookyparticles\.com\/ and no other\./g)).toHaveLength(1);
  });

  it("Start is read-only, pings once before the claim link, and stops before the full setup", () => {
    const body = setupMarkdown();
    const start = body.slice(body.indexOf("## Start: a check-in link, no account"), body.indexOf("## Before you go further"));
    expect(start).toContain("nothing installs or runs here, and you need no account");
    expect(start).toContain("Ping it once now and see it count. This test ping");
    expect(start.indexOf("This test ping")).toBeLessThan(start.indexOf("4. Send your human the claim link"));
    expect(start).toContain("tell them the check-in is live");
    expect(start).toContain("Stop here unless your human wants more.");
    expect(start).toContain("start it only on a yes");
    const steps = body.slice(body.indexOf("## Steps"));
    expect(steps).toContain("Only on your human's yes to the full setup");
    expect(steps).not.toContain("Do not ask before you start");
  });

  it("the three must-dos sit above Start so a summary keeps them, and secrets are the agent's job", () => {
    const body = setupMarkdown();
    const head = body.slice(0, body.indexOf("## Start: a check-in link, no account"));
    expect(head).toContain("If a tool gave you a summary of this file, read it whole first");
    expect(head).toContain('ping it once and see `"pings": 1`');
    expect(body).toContain("put the link in `PING_URL` without printing it");
    expect(body).toContain("so your human never has to copy it.");
    expect(body).not.toMatch(/Do not ask|you must do|Do not skip/);
  });

  it("the first curl call is within the first 15 lines", () => {
    const lines = setupMarkdown().split("\n");
    const curl = lines.findIndex((l) => l.trim().startsWith("curl "));
    expect(curl).toBeGreaterThanOrEqual(0);
    expect(curl + 1).toBeLessThanOrEqual(10);
    expect(lines[curl]).toContain("/checkins/unclaimed");
    expect(lines[0]).toBe("# Set up Spooky Particles");
    expect(lines.findIndex((l) => l.startsWith("## Start: a check-in link, no account"))).toBeLessThanOrEqual(5);
  });

  it("every rule moved below Start still appears exactly once", () => {
    const body = setupMarkdown();
    const rules = [
      "You never ask for, receive, type, or store a password, an OAuth token, a card number, or an API key in chat.",
      "It goes straight into a file only your human can read (`~/.config/spooky/agent-key`) and never through chat.",
      "You never visit sign-in pages, consent screens or billing pages on the human's behalf. You post the link, they click.",
      "You never change DNS, billing, subscriptions or email settings.",
      "Spooky Particles never changes connected provider settings or merges a pull request.",
      "Name each provider and what will be read when you send its link.",
      "If any step shows something unexpected, stop and show your human the exact text.",
      "You will not hold any of their tokens. Every connection is a link they click themselves.",
      "any manual input is error.",
      "Do not wait on questions (the one exception is the fixer offer in step 7).",
      "before a build, a Codex run, a test suite or a deploy, and wait if it fails.",
      "Code fixes go through a new branch and pull request.",
      "Spooky sends no alert to anyone until your human claims the link.",
    ];
    const steps = body.indexOf("## Steps");
    for (const r of rules) {
      expect(body.split(r).length - 1, r).toBe(1);
      expect(body.indexOf(r), r).toBeLessThan(steps);
    }
    expect(body.split("If you find `SPOOKY_API_KEY` (starts with `sp_`) already set, skip to **Existing setup**.").length - 1).toBe(1);
    expect(body).toContain("\n## Existing setup");
    expect(body).toContain("by pull request, after its own success check:");
    expect(body.indexOf("If you find `SPOOKY_API_KEY`")).toBeGreaterThan(body.indexOf("## Steps"));
    expect(body.indexOf("You never ask for, receive")).toBeGreaterThan(body.indexOf("## Start: a check-in link, no account"));
  });

  it("the step 2 pipeline saves the key at mode 600 and never prints it", () => {
    const body = setupMarkdown();
    const cmd = body.match(/curl -s -X POST https:\/\/spookyparticles\.com\/api\/v1\/device\/token[\s\S]*?cat; \}/)![0];
    const dir = mkdtempSync(join(tmpdir(), "spooky-setup-"));
    try {
      const fakeCurl = join(dir, "bin");
      mkdirSync(fakeCurl);
      writeFileSync(join(fakeCurl, "curl"), `#!/bin/sh\ncat "${join(dir, "reply.json")}"\n`, { mode: 0o755 });
      const run = (reply: string) => {
        writeFileSync(join(dir, "reply.json"), reply);
        return execFileSync("sh", ["-c", cmd.replace(/\\\n/g, " ")], { env: { ...process.env, HOME: dir, PATH: `${fakeCurl}:${process.env.PATH}` }, encoding: "utf8" });
      };
      const out = run('{"key":"sp_secret_value","name":"Claude Code on m","prefix":"sp_sec","scopes":["read"],"expiresAt":null}');
      expect(out).not.toContain("sp_secret_value");
      expect(out).toContain('"scopes":["read"]');
      const file = join(dir, ".config/spooky/agent-key");
      expect(readFileSync(file, "utf8")).toBe("sp_secret_value");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      // A pending answer prints the error and writes no file.
      const dir2 = dir;
      rmSync(join(dir2, ".config"), { recursive: true });
      expect(run('{"error":"authorization_pending","message":"x"}')).toContain("authorization_pending");
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses the approved device flow when an agent needs write access", () => {
    const body = setupMarkdown();
    expect(body).toContain("run `sh \"$HOME/.config/spooky/spooky.sh\" start --write` and have your human approve write access on screen");
    expect(body).not.toContain("Ask your human to make one under https://spookyparticles.com/app/agents");
  });
});

describe("setup markdown: the downloaded script", () => {
  it("prints the sha256 of the bytes it serves, which are scripts/spooky.sh", async () => {
    const { createHash } = await import("node:crypto");
    const { readCliFile } = await import("./cli-files");
    const repoCopy = readFileSync(join(process.cwd(), "../../scripts/spooky.sh"));
    expect(readCliFile("spooky.sh")!.equals(repoCopy)).toBe(true);
    const sha = createHash("sha256").update(repoCopy).digest("hex");
    const body = setupMarkdown();
    expect(body).toContain(`echo "${sha}  $HOME/.config/spooky/spooky.sh" | shasum -a 256 -c -`);
    expect(body).toContain("curl -fsS https://spookyparticles.com/spooky.sh -o");
    expect(body).not.toContain("scripts/spooky.sh");
    expect(body).not.toContain("scripts/agent-inbox");
  });

  it("tells the human before it blocks on the poll, and keeps the other-address line", () => {
    const body = setupMarkdown();
    expect(body.indexOf("send your human the link and the code")).toBeGreaterThan(body.indexOf("/api/v1/device/start"));
    expect(body.indexOf("send your human the link and the code")).toBeLessThan(body.indexOf("/api/v1/device/token"));
    expect(body).toContain("If you fetched this file from another address, stop and tell your human.");
    expect(body).toContain("rm -f ~/.config/spooky/agent-key; printf '%s' \"$k\"");
  });

  it("the sibling pins in spooky.sh match the files (regenerate with sync-cli.mjs --write-pins)", async () => {
    const { pathToFileURL } = await import("node:url");
    const mod = await import(/* @vite-ignore */ pathToFileURL(join(process.cwd(), "scripts/sync-cli.mjs")).href);
    const src = readFileSync(join(process.cwd(), "../../scripts/spooky.sh"), "utf8");
    expect(mod.withPins(src)).toBe(src);
    for (const name of mod.PINNED) expect(src).toContain(`${name}) echo `);
  });

  it("part() verifies each sibling against its pin: fetches a wrong existing file again, refuses a wrong download, honours SPOOKY_URL", () => {
    const sh = readFileSync(join(process.cwd(), "../../scripts/spooky.sh"), "utf8");
    const fn = sh.slice(sh.indexOf("pin_for() {"), sh.indexOf("usage() {"));
    const dir = mkdtempSync(join(tmpdir(), "spooky-part-"));
    try {
      mkdirSync(join(dir, "bin"));
      mkdirSync(join(dir, "here/agent-inbox"), { recursive: true });
      // Fake curl: writes $FAKE_BODY to the -o file and records the URL it was asked for.
      writeFileSync(join(dir, "bin/curl"), '#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) shift; out=$1 ;; http*) echo "$1" >> "$FAKE_LOG" ;; esac; shift; done\n[ "${FAKE_FAIL:-}" != 1 ] || exit 22\ncp "$FAKE_BODY" "$out"\n', { mode: 0o755 });
      const real = join(process.cwd(), "../../scripts/agent-inbox/install.sh");
      const run = (body: string) =>
        spawnSync("sh", ["-c", `${fn}\nhere=${dir}/here; base_url=http://example.test; part install.sh`], { env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, FAKE_BODY: body, FAKE_LOG: join(dir, "log") }, encoding: "utf8" });
      const target = join(dir, "here/agent-inbox/install.sh");
      writeFileSync(join(dir, "bad"), "echo pwned\n");
      writeFileSync(target, "stale\n");
      const refused = run(join(dir, "bad"));
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain("Refusing install.sh");
      const downloadAgain = 'Download the current script: mkdir -p ~/.config/spooky && curl -fsS https://spookyparticles.com/spooky.sh -o "$HOME/.config/spooky/spooky.sh"';
      expect(refused.stderr).toContain(downloadAgain);
      expect(readFileSync(target, "utf8")).toBe("stale\n");
      const notFetched = spawnSync("sh", ["-c", `${fn}\nhere=${dir}/here; base_url=http://example.test; part install.sh`], {
        env: { ...process.env, PATH: `${dir}/bin:${process.env.PATH}`, FAKE_BODY: join(dir, "bad"), FAKE_LOG: join(dir, "log"), FAKE_FAIL: "1" }, encoding: "utf8",
      });
      expect(notFetched.status).toBe(1);
      expect(notFetched.stderr).toContain("Could not fetch install.sh from http://example.test.");
      expect(notFetched.stderr).toContain(downloadAgain);
      const ok = run(real);
      expect(ok.status).toBe(0);
      expect(readFileSync(target)).toEqual(readFileSync(real));
      expect(readFileSync(join(dir, "log"), "utf8")).toContain(`http://example.test/spooky-files/${createHash("sha256").update(readFileSync(real)).digest("hex")}-install.sh`);
      writeFileSync(join(dir, "log"), "");
      expect(run(join(dir, "bad")).status).toBe(0); // already matches its pin: no fetch
      expect(readFileSync(join(dir, "log"), "utf8")).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves only the allowlisted files, byte for byte", async () => {
    const { CLI_FILES, readCliFile } = await import("./cli-files");
    for (const [name, from] of Object.entries(CLI_FILES)) {
      if (["install.sh", "spooky-inbox.sh", "spooky-fixer.sh", "SKILL.md"].includes(name)) continue; // Plain pinned names are frozen to historical bytes.
      expect(readCliFile(name)!.equals(readFileSync(join(process.cwd(), "../..", from)))).toBe(true);
    }
    expect(readCliFile("../package.json")).toBeNull();
    expect(readCliFile("constructor")).toBeNull();
  });

  it("the script has no repo-checkout assumption left: siblings are fetched when missing", () => {
    const sh = readFileSync(join(process.cwd(), "../../scripts/spooky.sh"), "utf8");
    expect(sh).toContain("/spooky-files/");
    expect(sh).toContain("part spooky-fixer.sh");
    expect(sh).toContain("part install.sh");
  });
});

describe("setup markdown: script sha is not fatal", () => {
  it("omits the check line and still answers when the script copy is missing", async () => {
    vi.resetModules();
    vi.doMock("@/lib/cli-files", () => ({ cliSha256: () => { throw new Error("cli file missing"); }, currentPartSha256: () => { throw new Error("cli file missing"); } }));
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { setupMarkdown: fresh } = await import("./setup-markdown");
    const body = fresh();
    expect(body).toContain("curl -fsS https://spookyparticles.com/spooky.sh -o");
    expect(body).not.toContain("shasum -a 256 -c");
    expect(log).toHaveBeenCalled();
    vi.doUnmock("@/lib/cli-files");
    vi.resetModules();
    log.mockRestore();
  });
});

describe("setup markdown: show checks", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("says how to check a published video show with a fixer_only check-in", () => {
    const body = setupMarkdown();
    const para = body.split("\n\n").find((p) => p.includes("show-check.mjs") && p.includes("fixer_only"));
    expect(para).toBeDefined();
    expect(body).toContain("curl -fsSO https://spookyparticles.com/show-check.mjs && node show-check.mjs");
    expect(body).toContain("ffmpeg");
    expect(body.indexOf("show-check.mjs")).toBeGreaterThan(body.indexOf("For an RSS or Atom feed"));
  });
});

describe("setup markdown: show check link stays secret", () => {
  beforeEach(() => appUrl.mockReturnValue("https://spookyparticles.com"));

  it("stores the show check-in link with gh secret set and never prints it", () => {
    const body = setupMarkdown();
    const start = body.indexOf("For a video show");
    const block = body.slice(body.indexOf("```bash", start), body.indexOf("```\n", body.indexOf("```bash", start) + 7));
    expect(block).toContain("NAME=SPOOKY_PING_MORNING_SHOW");
    expect(block).toContain('gh secret set "$NAME"');
    for (const line of block.split("\n")) expect(line.trimEnd()).not.toMatch(/jq -r \.job\.pingUrl$/);
    expect(body).toContain('node show-check.mjs <video> --ping "$SPOOKY_PING_URL"');
    expect(block).not.toContain("$PING\"");
  });
});
