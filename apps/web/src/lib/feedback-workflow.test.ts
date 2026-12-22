import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { parse } from "yaml";

const root = join(__dirname, "../../../..");
const workflowText = readFileSync(join(root, ".github/workflows/spooky-feedback.yml"), "utf8");
const wf = parse(workflowText) as {
  jobs: {
    propose: { steps: { uses?: string; with?: Record<string, unknown> }[] };
    publish: { steps: { name?: string; run?: string }[] };
  };
};

it("disables Vercel builds for every branch except master", () => {
  const vercel = JSON.parse(readFileSync(join(root, "apps/web/vercel.json"), "utf8"));
  expect(vercel.git.deploymentEnabled).toEqual({ "**": false, master: true });
  expect(vercel.git.deploymentEnabled).not.toHaveProperty("*");
});

it("keeps the feedback file tools inside the checkout", () => {
  const action = wf.jobs.propose.steps.find((step) => step.uses?.startsWith("anthropics/claude-code-action"));
  const args = String(action?.with?.claude_args);
  expect(args).toContain('--allowedTools "Read(./**),Edit(./**),Write(./**),Grep,Glob"');
  expect(args).toContain("Read(//proc/**),Read(//sys/**),Read(//home/runner/work/_temp/**)");

  const settings = JSON.parse(String(action?.with?.settings));
  expect(settings).toEqual({
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      deny: ["Read(//proc/**)", "Read(//sys/**)", "Edit(//proc/**)"],
    },
  });
});

it("refuses feedback changes to workflow or deploy settings", () => {
  const publish = wf.jobs.publish.steps.find((step) => step.name === "Push a branch and open a draft pull request");
  const run = String(publish?.run);
  expect(run).toContain('git status --porcelain --untracked-files=all > "$RUNNER_TEMP/changed.txt"');
  expect(run).toContain("Refused: the change touched deploy settings.");

  const patterns = [...run.matchAll(/grep -qE '([^']+)' "\$RUNNER_TEMP\/changed\.txt"/g)].map((match) => match[1]);
  expect(patterns.length).toBeGreaterThanOrEqual(2);
  const refuses = (line: string) =>
    patterns.some((pattern) => spawnSync("grep", ["-E", pattern], { input: `${line}\n` }).status === 0);

  for (const line of [
    "?? apps/web/vercel.ts",
    "?? apps/web/vercel.mts",
    "?? apps/web/vercel.cjs",
    "?? apps/web/vercel.toml",
    "?? vercel.ts",
    " M apps/web/vercel.json",
    " M apps/web/scripts/vercel-ignore.sh",
    " M .github/workflows/x.yml",
    '?? "a b/vercel.json"',
  ]) {
    expect(refuses(line), line).toBe(true);
  }
  for (const line of [
    " M apps/web/src/lib/vercel-error-pages.ts",
    " M apps/web/content/vercel-build-failed.md",
    " M apps/web/src/lib/providers/vercel.ts",
    " M apps/web/src/workflows/steps/vercel.ts",
  ]) {
    expect(refuses(line), line).toBe(false);
  }
});
