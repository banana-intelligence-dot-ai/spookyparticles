import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));

import { setupMarkdown } from "./setup-markdown";

const WEB_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(WEB_ROOT, "../..");
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWx";
const PING_URL = `https://spookyparticles.com/api/ping/${TOKEN}`;
const SHELL_MARKER = "__SHELL_STILL_ALIVE__";

function bashFences(text: string): string[] {
  return [...text.matchAll(/```bash\r?\n([\s\S]*?)\r?\n\s*```/g)].map((match) => match[1]);
}

function createBlocks(): Array<{ name: string; block: string }> {
  const sources = [
    ["setup.md", setupMarkdown()],
    ["check-ins.md", readFileSync(join(WEB_ROOT, "content/docs/check-ins.md"), "utf8")],
    ["ai-video-quality-check.md", readFileSync(join(WEB_ROOT, "content/ai-video-quality-check.md"), "utf8")],
  ] as const;
  return sources.flatMap(([source, text]) => bashFences(text)
    .filter((block) => block.includes('gh secret set "$NAME"') && block.includes("/api/v1/checkins") && block.includes("curl"))
    .map((block, index) => ({ name: `${source} block ${index + 1}`, block })));
}

function tokenBlock(): string {
  return bashFences(setupMarkdown()).find((block) => block.includes("claude-fix-job-token") && block.includes('gh secret set "$NAME"')) ?? "";
}

function existingPingBlock(): string {
  return bashFences(setupMarkdown()).find((block) => block.includes("PING_URL") && block.includes('gh secret set "$NAME"') && !block.includes("/api/v1/checkins")) ?? "";
}

function realTool(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`${name} is required to run this test`);
}

type HarnessOptions = {
  curlBody?: string;
  ghList?: string;
  ghListFails?: boolean;
  ghSaveFails?: boolean;
  includeCurl?: boolean;
  includeGh?: boolean;
  includeJq?: boolean;
  oldJq?: boolean;
  includeSecurity?: boolean;
  securityFails?: boolean;
  token?: string;
  pingUrl?: string;
};

function runBlock(shell: string, block: string, options: HarnessOptions = {}) {
  const dir = mkdtempSync(join(tmpdir(), "spooky-secret-save-"));
  const bin = join(dir, "bin");
  const calls = join(dir, "calls");
  const secret = join(dir, "secret");
  writeFileSync(calls, "");
  mkdirSync(bin);

  const executable = (name: string, body: string) => {
    const file = join(bin, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
  };
  // jq 1.6 exits 0 with -e when its input is empty.
  if (options.oldJq) executable("jq", `#!/bin/sh\nin="$(/bin/cat; printf x)"\nin="\${in%x}"\ncase " $* " in *" -s"*|*" -es"*|*" -Rse"*) ;; *) [ -z "$in" ] && exit 0 ;; esac\nprintf '%s' "$in" | ${realTool("jq")} "$@"\n`);
  else if (options.includeJq !== false) symlinkSync(realTool("jq"), join(bin, "jq"));
  if (options.includeCurl !== false) executable("curl", '#!/bin/sh\nprintf \'curl\\n\' >> "$CALLS"\n/bin/cat >/dev/null\nprintf \'%s\' "$CURL_BODY"\n');
  if (options.includeGh !== false) executable("gh", '#!/bin/sh\nif [ "$1" = secret ] && [ "$2" = list ]; then\n  printf \'gh-list\\n\' >> "$CALLS"\n  [ "$GH_LIST_FAILS" = 1 ] && exit 1\n  printf \'%s\' "$GH_LIST"\n  exit 0\nfi\nif [ "$1" = secret ] && [ "$2" = set ]; then\n  printf \'gh-set\\n\' >> "$CALLS"\n  /bin/cat > "$SECRET_FILE"\n  [ "$GH_SAVE_FAILS" = 1 ] && exit 1\n  exit 0\nfi\nexit 2\n');
  if (options.includeSecurity) executable("security", '#!/bin/sh\nprintf \'security\\n\' >> "$CALLS"\n[ "$SECURITY_FAILS" = 1 ] && exit 44\nprintf \'%s\' "$KEYCHAIN_TOKEN"\n');

  const result = spawnSync(shell, ["-c", `${block}\nprintf 'status=%s ${SHELL_MARKER}\\n' "$?"`], {
    encoding: "utf8",
    env: {
      NODE_ENV: "test",
      PATH: bin,
      HOME: dir,
      CALLS: calls,
      SECRET_FILE: secret,
      CURL_BODY: options.curlBody ?? "",
      GH_LIST: options.ghList ?? "[]",
      GH_LIST_FAILS: options.ghListFails ? "1" : "0",
      GH_SAVE_FAILS: options.ghSaveFails ? "1" : "0",
      SECURITY_FAILS: options.securityFails ? "1" : "0",
      KEYCHAIN_TOKEN: options.token ?? "",
      PING_URL: options.pingUrl ?? "",
    },
  });
  const answer = {
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
    calls: readFileSync(calls, "utf8").trim().split("\n").filter(Boolean),
    secret: existsSync(secret) ? readFileSync(secret) : null,
  };
  rmSync(dir, { recursive: true, force: true });
  return answer;
}

const bash = realTool("bash");
const zsh = (() => {
  try { return realTool("zsh"); } catch { return null; }
})();
// zsh is not on every CI machine; the cases run in each shell that is present.
const shells = [{ name: "bash", executable: bash }, ...(zsh ? [{ name: "zsh", executable: zsh }] : [])];

describe("published check-in secret save blocks", () => {
  const blocks = createBlocks();

  it("extracts every real create-and-save block instead of keeping a test copy", () => {
    expect(blocks.map(({ name }) => name)).toEqual([
      "setup.md block 1",
      "setup.md block 2",
      "check-ins.md block 1",
      "ai-video-quality-check.md block 1",
    ]);
  });

  for (const { name: shellName, executable } of shells) {
    for (const { name, block } of blocks) {
      it(`${shellName}, ${name}: rejects bad answers and protects the existing secret`, () => {
        const cases = [
          { name: "refused create", options: { curlBody: '{"error":"Too many requests"}' } },
          { name: "empty answer", options: { curlBody: "" } },
          { name: "empty answer, jq 1.6", options: { curlBody: "", oldJq: true } },
          { name: "real link after another line", options: { curlBody: JSON.stringify({ job: { pingUrl: `https://evil.test/x\n${PING_URL}` } }) } },
          { name: "non-Spooky link", options: { curlBody: `{"job":{"pingUrl":"https://evil.test/api/ping/${TOKEN}"}}` } },
          { name: "HTML answer", options: { curlBody: "<html>not json</html>" } },
          { name: "no jq", options: { includeJq: false, curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "no gh", options: { includeGh: false, curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "not a repo", options: { ghListFails: true, curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "name in use", options: { ghList: '[{"name":"SPOOKY_PING_NIGHTLY_BACKUP"},{"name":"SPOOKY_PING_MORNING_SHOW"}]', curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "unreadable secret list", options: { ghList: "not json", curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "empty secret list answer", options: { ghList: "", curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
          { name: "name in use, typed in lowercase", lowercase: true, options: { ghList: '[{"name":"SPOOKY_PING_NIGHTLY_BACKUP"},{"name":"SPOOKY_PING_MORNING_SHOW"}]', curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` }, noCurl: true },
        ];
        for (const testCase of cases) {
          const script = "lowercase" in testCase ? block.replace(/NAME=(\w+)/, (line) => `NAME=${line.slice(5).toLowerCase()}`) : block;
          const result = runBlock(executable, script, testCase.options);
          expect(result.output, `${name}: ${testCase.name}`).toContain("status=1");
          expect(result.output, `${name}: ${testCase.name}`).toContain(SHELL_MARKER);
          expect(result.output, `${name}: ${testCase.name}`).not.toContain(TOKEN);
          expect(result.output, `${name}: ${testCase.name}`).not.toContain("https://evil.test");
          expect(result.calls, `${name}: ${testCase.name}`).not.toContain("gh-set");
          if (testCase.noCurl) expect(result.calls, `${name}: ${testCase.name}`).not.toContain("curl");
          if (testCase.name === "refused create") expect(result.stderr, name).toContain("Too many requests");
        }
      });
    }

    for (const { name, block } of blocks) {
      it(`${shellName}, ${name}: reports a stranded job without leaking its link`, () => {
        const result = runBlock(executable, block, { curlBody: `{"job":{"pingUrl":"${PING_URL}"}}`, ghSaveFails: true });
        expect(result.output, name).toContain(SHELL_MARKER);
        expect(result.output, name).toContain("job exists");
        expect(result.output, name).toContain("https://spookyparticles.com/app/jobs");
        expect(result.output, name).not.toContain(TOKEN);
        expect(result.calls.filter((call) => call === "gh-set"), name).toHaveLength(1);
      });
    }

    for (const { name, block } of blocks) {
      it(`${shellName}, ${name}: saves exactly the validated link with no newline`, () => {
        const result = runBlock(executable, block, { curlBody: `{"job":{"pingUrl":"${PING_URL}"}}` });
        expect(result.output, name).toContain(SHELL_MARKER);
        expect(result.output, name).toContain("saved");
        expect(result.output, name).toContain("status=0");
        expect(result.output, name).not.toContain(TOKEN);
        expect(result.secret?.equals(Buffer.from(PING_URL)), name).toBe(true);
      });
    }
  }
});

describe("published Keychain token save block", () => {
  const block = tokenBlock();
  const token = "claude-token-value";

  it("extracts the real token block", () => expect(block).not.toBe(""));

  for (const { name: shellName, executable } of shells) {
    it(`${shellName}: refuses a missing token and an existing name, then saves exact bytes`, () => {
      const missing = runBlock(executable, block, { includeSecurity: true, securityFails: true });
      expect(missing.output).toContain(SHELL_MARKER);
      expect(missing.calls).not.toContain("gh-set");

      const existing = runBlock(executable, block, { includeSecurity: true, token, ghList: '[{"name":"CLAUDE_CODE_OAUTH_TOKEN"}]' });
      expect(existing.output).toContain(SHELL_MARKER);
      expect(existing.output).not.toContain(token);
      expect(existing.calls).not.toContain("security");
      expect(existing.calls).not.toContain("gh-set");

      const unreadable = runBlock(executable, block, { includeSecurity: true, token, ghList: "not json" });
      expect(unreadable.output).toContain("status=1");
      expect(unreadable.calls).not.toContain("gh-set");

      const success = runBlock(executable, block, { includeSecurity: true, token });
      expect(success.output).toContain(SHELL_MARKER);
      expect(success.output).toContain("saved");
      expect(success.output).not.toContain(token);
      expect(success.secret?.equals(Buffer.from(token))).toBe(true);
    });
  }
});

describe("the no-account existing-link block", () => {
  const block = existingPingBlock();

  it("extracts the real block", () => expect(block).not.toBe(""));

  for (const { name: shellName, executable } of shells) {
    it(`${shellName}: validates the existing link and never replaces a name`, () => {
      const invalid = runBlock(executable, block, { pingUrl: `https://evil.test/api/ping/${TOKEN}` });
      expect(invalid.output).toContain(SHELL_MARKER);
      expect(invalid.output).not.toContain(TOKEN);
      expect(invalid.calls).not.toContain("gh-set");

      for (const [label, options] of [
        ["empty", { pingUrl: "" }],
        ["empty, jq 1.6", { pingUrl: "", oldJq: true }],
        ["two lines", { pingUrl: `https://evil.test/x\n${PING_URL}` }],
        ["trailing newline", { pingUrl: `${PING_URL}\n` }],
      ] as const) {
        const result = runBlock(executable, block, options);
        expect(result.output, label).toContain("status=1");
        expect(result.output, label).not.toContain(TOKEN);
        expect(result.calls, label).not.toContain("gh-set");
      }

      const failedSave = runBlock(executable, `${block}\n[ "$PING_URL" = "${PING_URL}" ] && printf 'link kept\\n'`, { pingUrl: PING_URL, ghSaveFails: true });
      expect(failedSave.output).toContain("link kept");
      expect(failedSave.output).toContain("Run only this step again");
      expect(failedSave.output).not.toContain("/app/jobs");
      expect(failedSave.output).not.toContain(TOKEN);

      const existing = runBlock(executable, block, { pingUrl: PING_URL, ghList: '[{"name":"SPOOKY_PING_NIGHTLY_BACKUP"}]' });
      expect(existing.output).toContain(SHELL_MARKER);
      expect(existing.output).not.toContain(TOKEN);
      expect(existing.calls).not.toContain("gh-set");

      const unreadable = runBlock(executable, block, { pingUrl: PING_URL, ghList: "not json" });
      expect(unreadable.output).toContain("status=1");
      expect(unreadable.calls).not.toContain("gh-set");

      const success = runBlock(executable, block, { pingUrl: PING_URL });
      expect(success.output).toContain(SHELL_MARKER);
      expect(success.output).not.toContain(TOKEN);
      expect(success.secret?.equals(Buffer.from(PING_URL))).toBe(true);
    });
  }
});

function unsafeSecretSave(text: string): string[] {
  const directPipe = /\b(?:jq|security)\b[^\n|]*(?:(?:\\\r?\n\s*)?\|\s*(?:\r?\n\s*)?)gh\s+secret\s+set\b/g;
  const sharedName = /gh\s+secret\s+set\s+(?:SPOOKY_PING_URL|SPOOKY_SHOW_PING)\b/g;
  return [...text.matchAll(directPipe), ...text.matchAll(sharedName)].map((match) => match[0]);
}

function filesUnder(root: string): string[] {
  const answer: string[] = [];
  const visit = (file: string) => {
    const relative = path.relative(REPO_ROOT, file);
    if (relative.includes("node_modules") || relative.includes(".next")) return;
    const info = lstatSync(file);
    if (info.isSymbolicLink()) return;
    if (info.isDirectory()) {
      for (const child of readdirSync(file)) visit(join(file, child));
    } else if (statSync(file).isFile()) answer.push(file);
  };
  visit(root);
  return answer;
}

describe("unsafe secret-save instruction guard", () => {
  it("detects the old same-line and continued pipelines", () => {
    expect(unsafeSecretSave("jq -r .job.pingUrl | gh secret set SPOOKY_PING_URL")).not.toEqual([]);
    expect(unsafeSecretSave("security find-generic-password -w \\\n  | gh secret set CLAUDE_CODE_OAUTH_TOKEN")).not.toEqual([]);
  });

  it("finds none in published instructions or generator source", () => {
    const roots = ["apps/web/content", "apps/web/src", "skills", "packages", "docs", "README.md", "public"];
    const findings: string[] = [];
    for (const relative of roots) {
      const root = join(REPO_ROOT, relative);
      if (!existsSync(root)) continue;
      const files = statSync(root).isDirectory() ? filesUnder(root) : [root];
      for (const file of files) {
        const rel = path.relative(REPO_ROOT, file);
        if (/\.test\.[cm]?[jt]sx?$/.test(file) || rel.startsWith("docs/briefs/20")) continue;
        const matches = unsafeSecretSave(readFileSync(file, "utf8"));
        if (matches.length) findings.push(`${rel}: ${matches.join(" | ")}`);
      }
    }
    expect(findings).toEqual([]);
  });
});
