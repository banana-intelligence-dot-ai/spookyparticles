import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cliResponse, readCliFile } from "./cli-files";
import { GET } from "../app/spooky-files/[name]/route";

const root = join(process.cwd(), "../..");
const archive = join(root, "scripts/cli-archive");
const manifest = JSON.parse(readFileSync(join(archive, "manifest.json"), "utf8")) as {
  versions: { commit: string; script: string; fetch: string; pins: Record<string, string> }[];
};
type Manifest = typeof manifest;
const published = ["b1059080", "367fd4a7", "522f6d51", "134f5236", "e3a91e80", "c4c54810", "68979e58", "50e565e0", "33473567", "2185ab22"];
const publishedScripts = ["c045aa74b47e193e2c6d6fb206b7ef39f102d9a3245676c5a0df5f0016ccd6b4"];
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const archived = (name: string) => readFileSync(join(archive, name));
const sourcePart: Record<string, string> = { "install.sh": "scripts/agent-inbox/install.sh", "spooky-inbox.sh": "scripts/agent-inbox/spooky-inbox.sh", "spooky-fixer.sh": "scripts/agent-inbox/spooky-fixer.sh", "SKILL.md": "skills/spooky/SKILL.md" };

function defects(entries = manifest.versions, files = new Map(readdirSync(archive).map((name) => [name, archived(name)]))) {
  const found: string[] = [];
  for (const commit of published) if (!entries.some((v) => v.commit === commit)) found.push(`missing version ${commit}`);
  for (const script of publishedScripts) if (!entries.some((v) => v.script === script)) found.push(`missing script ${script}`);
  for (const v of entries) {
    for (const [name, sha] of [["spooky.sh", v.script], ...Object.entries(v.pins)]) {
      const key = `${sha}-${name}`;
      const bytes = files.get(key);
      if (!bytes) found.push(`missing ${key}`);
      else if (digest(bytes) !== sha) found.push(`changed ${key}`);
    }
  }
  const current = entries.find((v) => v.script === digest(readFileSync(join(root, "scripts/spooky.sh"))));
  if (!current) found.push("current script not archived");
  else for (const name of ["install.sh", "spooky-inbox.sh", "spooky-fixer.sh", "SKILL.md"])
    if (current.pins[name] !== digest(readFileSync(join(root, sourcePart[name])))) found.push(`current ${name} not archived`);
  return found;
}

function baseRef(cwd = root, env: Record<string, string | undefined> = process.env): { ref: string; branch: string } | null {
  const candidates = env.GITHUB_BASE_REF ? [`origin/${env.GITHUB_BASE_REF}`, "origin/master", "origin/main"] : ["origin/master", "origin/main"];
  for (const candidate of candidates) {
    const result = spawnSync("git", ["rev-parse", "--verify", `${candidate}^{commit}`], { cwd, encoding: "utf8" });
    if (result.status !== 0) continue;
    const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" });
    return { ref: head.status === 0 && head.stdout.trim() === result.stdout.trim() ? "HEAD^1" : candidate, branch: candidate };
  }
  if (env.CI === "true" || env.GITHUB_ACTIONS === "true") {
    throw new Error(`CLI archive guard found no base ref (${candidates.join(", ")}). CI must check out the full base-branch history.`);
  }
  return null;
}

function baseManifest(cwd = root, env: Record<string, string | undefined> = process.env): Manifest | null {
  const ref = baseRef(cwd, env);
  if (!ref) return null;
  try {
    return JSON.parse(execFileSync("git", ["show", `${ref.ref}:scripts/cli-archive/manifest.json`], { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString()) as Manifest;
  } catch {
    if (env.CI === "true" || env.GITHUB_ACTIONS === "true") {
      throw new Error(`CLI archive guard could not read scripts/cli-archive/manifest.json from ${ref.ref}. CI must check out the full base-branch history.`);
    }
    return null;
  }
}

function baseDefects(prior: Manifest | null, current = manifest): string[] {
  if (!prior) return [];
  return prior.versions.filter((entry) => !current.versions.some((candidate) => JSON.stringify(candidate) === JSON.stringify(entry))).map((entry) => `published base entry changed or missing: ${entry.script}`);
}

describe("published CLI archive", () => {
  it("keeps every published version and detects missing, changed, and unarchived bytes", () => {
    expect(defects()).toEqual([]);
    expect(baseDefects(baseManifest())).toEqual([]);
    expect(defects(manifest.versions.filter((v) => v.commit !== "50e565e0"))).toContain("missing version 50e565e0");
    const files = new Map(readdirSync(archive).map((name) => [name, archived(name)]));
    const key = `${manifest.versions[7].script}-spooky.sh`;
    files.delete(key);
    expect(defects(manifest.versions, files)).toContain(`missing ${key}`);
    files.set(key, Buffer.from("changed"));
    expect(defects(manifest.versions, files)).toContain(`changed ${key}`);
    expect(defects(manifest.versions.filter((v) => v.commit !== "current"))).toContain("current script not archived");
    const changed = structuredClone(manifest.versions);
    changed[changed.length - 1].pins["install.sh"] = "0".repeat(64);
    expect(defects(changed)).toContain("current install.sh not archived");
  });

  it("goes red for dropped, edited, and deleted published entries before and after commit", () => {
    const scenarios = [
      { name: "dropped entry", expected: `missing script ${publishedScripts[0]}`, change(dir: string) { const file = join(dir, "scripts/cli-archive/manifest.json"); const value = JSON.parse(readFileSync(file, "utf8")) as Manifest; value.versions = value.versions.filter((entry) => entry.script !== publishedScripts[0]); writeFileSync(file, JSON.stringify(value, null, 2) + "\n"); } },
      { name: "edited entry", expected: "published base entry changed or missing", change(dir: string) { const file = join(dir, "scripts/cli-archive/manifest.json"); const value = JSON.parse(readFileSync(file, "utf8")) as Manifest; const entry = value.versions.find((candidate) => candidate.script === publishedScripts[0]); if (!entry) throw new Error("published fixture missing"); entry.fetch = "edited"; writeFileSync(file, JSON.stringify(value, null, 2) + "\n"); } },
      { name: "deleted file", expected: `missing ${publishedScripts[0]}-spooky.sh`, change(dir: string) { unlinkSync(join(dir, "scripts/cli-archive", `${publishedScripts[0]}-spooky.sh`)); } },
    ];
    for (const scenario of scenarios) for (const committed of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), "spooky-archive-guard-"));
      try {
        execFileSync("git", ["clone", "--shared", "--quiet", root, dir]);
        const ref = baseRef(root);
        const branch = ref?.branch ?? "origin/master";
        if (ref) execFileSync("git", ["update-ref", `refs/remotes/${branch}`, execFileSync("git", ["rev-parse", ref.ref], { cwd: root, encoding: "utf8" }).trim()], { cwd: dir });
        if (!existsSync(join(dir, "node_modules"))) symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
        copyFileSync(join(root, "scripts/spooky.sh"), join(dir, "scripts/spooky.sh"));
        copyFileSync(join(root, "skills/spooky/SKILL.md"), join(dir, "skills/spooky/SKILL.md"));
        cpSync(archive, join(dir, "scripts/cli-archive"), { recursive: true });
        execFileSync("git", ["add", "scripts/spooky.sh", "scripts/cli-archive"], { cwd: dir });
        execFileSync("git", ["-c", "user.name=Archive Guard", "-c", "user.email=archive-guard@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "--quiet", "-m", "valid archive baseline"], { cwd: dir });
        scenario.change(dir);
        if (committed) {
          execFileSync("git", ["add", "-A"], { cwd: dir });
          execFileSync("git", ["-c", "user.name=Archive Guard", "-c", "user.email=archive-guard@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "--quiet", "-m", scenario.name], { cwd: dir });
        }
        copyFileSync(join(root, "apps/web/src/lib/cli-archive.test.ts"), join(dir, "apps/web/src/lib/cli-archive.test.ts"));
        const result = spawnSync(join(root, "node_modules/.bin/vitest"), ["run", "src/lib/cli-archive.test.ts", "--testNamePattern", "keeps every published"], {
          cwd: join(dir, "apps/web"), env: { ...process.env, CI: "true", GITHUB_BASE_REF: branch.slice(7) }, encoding: "utf8",
        });
        const output = `${result.stdout}\n${result.stderr}`;
        expect(result.status, `${scenario.name}, committed=${committed}\n${output}`).not.toBe(0);
        expect(output, `${scenario.name}, committed=${committed}`).toContain(scenario.expected);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  }, 120000);

  it("fails clearly in CI when the base branch is unavailable, but keeps fixed checks locally", () => {
    const dir = mkdtempSync(join(tmpdir(), "spooky-archive-no-base-"));
    try {
      expect(() => baseManifest(dir, { CI: "true", GITHUB_BASE_REF: "missing" })).toThrow("CI must check out the full base-branch history");
      expect(baseManifest(dir, {})).toBeNull();
      expect(defects(manifest.versions.filter((entry) => entry.script !== publishedScripts[0]))).toContain(`missing script ${publishedScripts[0]}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("serves frozen plain names and rejects invalid route names", async () => {
    for (const [name, sha] of Object.entries(manifest.versions[8].pins)) {
      const frozen = name === "SKILL.md" ? sha : manifest.versions[7].pins[name];
      expect(readCliFile(name)).toEqual(archived(`${frozen}-${name}`));
    }
    for (const name of ["0".repeat(64) + "-install.sh", "unknown.sh", "%2F", "a%2Fb", "..", "../install.sh"])
      expect((await GET(new Request("http://test/spooky-files/" + encodeURIComponent(name)), { params: Promise.resolve({ name }) })).status).toBe(404);
    const v = manifest.versions[7];
    const response = cliResponse(`${v.pins["install.sh"]}-install.sh`);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(archived(`${v.pins["install.sh"]}-install.sh`));
  });

  it("runs each pinned loader's real part() with empty and saved parts through the route", async () => {
    const pinned = manifest.versions.filter((entry) => entry.pins["install.sh"]);
    for (const [index, v] of pinned.entries()) {
      const script = archived(`${v.script}-spooky.sh`).toString();
      const fn = script.slice(script.indexOf("pin_for() {"), script.indexOf("usage() {"));
      for (const saved of [false, true]) {
        const dir = mkdtempSync(join(tmpdir(), "spooky-archive-"));
        try {
          mkdirSync(join(dir, "bin"));
          mkdirSync(join(dir, "home"));
          mkdirSync(join(dir, "here/agent-inbox"), { recursive: true });
          const files = join(dir, "responses");
          mkdirSync(files);
          for (const name of Object.keys(v.pins)) {
            const routeName = v.fetch === "sha256" ? `${v.pins[name]}-${name}` : name;
            const res = await GET(new Request(`http://test/spooky-files/${routeName}`), { params: Promise.resolve({ name: routeName }) });
            if (res.ok) writeFileSync(join(files, routeName), Buffer.from(await res.arrayBuffer()));
            if (saved) {
              const older = pinned.slice(0, index).reverse().find((entry) => entry.pins[name] && entry.pins[name] !== v.pins[name]);
              const sha = older?.pins[name] ?? v.pins[name];
              writeFileSync(join(dir, "here/agent-inbox", name), archived(`${sha}-${name}`));
            }
          }
          writeFileSync(join(dir, "bin/curl"), '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -o) shift; out=$1 ;; http*) url=$1 ;; esac; shift; done\nname=${url##*/}\n[ -f "$FAKE_RESPONSES/$name" ] || exit 22\ncp "$FAKE_RESPONSES/$name" "$out"\n', { mode: 0o755 });
          const result = spawnSync("sh", ["-c", `${fn}\nhere="$TEST_HERE"; base_url=http://test; for name in install.sh spooky-fixer.sh spooky-inbox.sh SKILL.md; do part "$name" || exit 1; done`], {
            env: { ...process.env, HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "home/config"), PATH: `${join(dir, "bin")}:${process.env.PATH}`, FAKE_RESPONSES: files, TEST_HERE: join(dir, "here") }, encoding: "utf8",
          });
          const expected = (!saved && v.commit === "50e565e0") || v.commit === "2185ab22" ? 1 : 0;
          expect(result.status, `${v.commit} saved=${saved}: ${result.stderr}`).toBe(expected);
          if (expected) expect(result.stderr).toContain("Refusing");
        } finally { rmSync(dir, { recursive: true, force: true }); }
      }
    }
  }, 30000);

  it("records that pre-pin scripts read only local siblings", () => {
    for (const v of manifest.versions.filter((entry) => entry.fetch === "local-siblings")) {
      const script = archived(`${v.script}-spooky.sh`).toString();
      expect(script).not.toContain("part() {");
      expect(script).toContain('"$here/agent-inbox/spooky-fixer.sh"');
      const dir = mkdtempSync(join(tmpdir(), "spooky-local-"));
      try {
        mkdirSync(join(dir, "home"));
        mkdirSync(join(dir, "bin"));
        writeFileSync(join(dir, "bin/security"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
        const file = join(dir, "spooky.sh");
        writeFileSync(file, script);
        const result = spawnSync("sh", [file, "start", "--sign-in-again"], {
          env: { NODE_ENV: "test", PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: join(dir, "home"), XDG_CONFIG_HOME: join(dir, "home/config") }, encoding: "utf8",
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toContain("spooky-fixer.sh");
      } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
});
