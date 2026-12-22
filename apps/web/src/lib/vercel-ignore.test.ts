import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("builds for an archive-only change", () => {
  const dir = mkdtempSync(join(tmpdir(), "spooky-vercel-ignore-"));
  try {
    mkdirSync(join(dir, "apps/web/scripts"), { recursive: true });
    mkdirSync(join(dir, "scripts/cli-archive"), { recursive: true });
    writeFileSync(join(dir, "apps/web/scripts/vercel-ignore.sh"), readFileSync(join(process.cwd(), "scripts/vercel-ignore.sh")));
    writeFileSync(join(dir, "scripts/cli-archive/manifest.json"), "{}\n");
    execFileSync("git", ["init", "--quiet"], { cwd: dir });
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["-c", "user.name=Vercel Ignore", "-c", "user.email=vercel-ignore@example.test", "commit", "--quiet", "-m", "base"], { cwd: dir });
    const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
    writeFileSync(join(dir, "scripts/cli-archive/manifest.json"), '{"versions":[]}\n');
    execFileSync("git", ["add", "."], { cwd: dir });
    execFileSync("git", ["-c", "user.name=Vercel Ignore", "-c", "user.email=vercel-ignore@example.test", "commit", "--quiet", "-m", "archive"], { cwd: dir });
    const result = spawnSync("sh", ["scripts/vercel-ignore.sh"], { cwd: join(dir, "apps/web"), env: { ...process.env, VERCEL_GIT_PREVIOUS_SHA: base } });
    expect(result.status).toBe(1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
