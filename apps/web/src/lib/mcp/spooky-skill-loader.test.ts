import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(process.cwd(), "../..");
const skill = readFileSync(join(root, "skills/spooky/SKILL.md"), "utf8");
const requestBlock = skill.match(/```sh\n([\s\S]*?)\n```/)?.[1];

// zsh is not on every CI machine; the case runs in each shell that is present.
const shells = ["sh", "zsh"].filter((shell) => shell === "sh" || spawnSync(shell, ["-c", "exit 0"]).status === 0);

describe("Spooky skill REST key loader", () => {
  it.each(shells)("uses XDG_CONFIG_HOME, strips CR, hides an exported key, and returns curl status in %s", (shell) => {
    expect(requestBlock).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), "spooky-skill-loader-"));
    try {
      const bin = join(dir, "bin");
      const config = join(dir, "config");
      mkdirSync(bin);
      mkdirSync(join(config, "spooky"), { recursive: true });
      writeFileSync(join(config, "spooky/agent-key"), "sp_saved_for_test\r\n");
      writeFileSync(join(bin, "security"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      writeFileSync(join(bin, "curl"), "#!/bin/sh\n[ \"${key+x}\" != x ] || exit 99\ncat > \"$CAPTURE_STDIN\"\nexit 23\n", { mode: 0o755 });
      const env = { ...process.env };
      delete env.SPOOKY_API_KEY;
      const result = spawnSync(shell, ["-c", `export key=sp_inherited_for_test\n${requestBlock}\nrequest_status=$?\nprintf 'status=%s after=yes key=%s\\n' "$request_status" "$key"`], {
        env: { ...env, PATH: `${bin}:/usr/bin:/bin`, HOME: join(dir, "unused-home"), XDG_CONFIG_HOME: config, CAPTURE_STDIN: join(dir, "stdin") },
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toContain("status=23 after=yes key=sp_inherited_for_test");
      expect(readFileSync(join(dir, "stdin"), "utf8")).toBe("Authorization: Bearer sp_saved_for_test\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("points every item skill that signs with SPOOKY_API_KEY to the loader", () => {
    const itemSkills = ["spooky-checkin", "spooky-cron-guard", "spooky-deploy-alerts", "spooky-deps", "spooky-error-alerts", "spooky-expiry", "spooky-previews", "spooky-public-secret", "spooky-sensitive", "spooky-service", "spooky-uptime"];
    for (const name of itemSkills) {
      const text = readFileSync(join(root, `skills/${name}/SKILL.md`), "utf8");
      expect(text, name).toContain("See the `spooky` skill's **How to call the API** section.");
    }
  });

  it("describes take responses without inventing a holder", () => {
    const text = readFileSync(join(root, "skills/spooky-public-secret/SKILL.md"), "utf8");
    expect(text).toContain("A 200 response returns the finding and its attempt, including when that attempt was already in progress");
    expect(text).toContain("A 409 `not_available` response means the finding was fixed or dismissed, is waiting on a pull request or a person, or used its three tries");
    expect(text).not.toContain("If another agent holds it");
  });

  it("keeps the served skill copy in sync", () => {
    expect(readFileSync(join(root, "apps/web/content/skills/spooky/SKILL.md"), "utf8")).toBe(skill);
  });
});
