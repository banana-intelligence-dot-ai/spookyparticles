import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const published = ["b1059080", "367fd4a7", "522f6d51", "134f5236", "e3a91e80", "c4c54810", "68979e58", "50e565e0", "33473567", "2185ab22"];
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const archived = (name: string) => readFileSync(join(archive, name));
const sourcePart: Record<string, string> = { "install.sh": "scripts/agent-inbox/install.sh", "spooky-inbox.sh": "scripts/agent-inbox/spooky-inbox.sh", "spooky-fixer.sh": "scripts/agent-inbox/spooky-fixer.sh", "SKILL.md": "skills/spooky/SKILL.md" };

function defects(entries = manifest.versions, files = new Map(readdirSync(archive).map((name) => [name, archived(name)]))) {
  const found: string[] = [];
  for (const commit of published) if (!entries.some((v) => v.commit === commit)) found.push(`missing version ${commit}`);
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

describe("published CLI archive", () => {
  it("keeps every published version and detects missing, changed, and unarchived bytes", () => {
    expect(defects()).toEqual([]);
    try {
      const prior = JSON.parse(execFileSync("git", ["show", "HEAD:scripts/cli-archive/manifest.json"], { cwd: root, stdio: ["ignore", "pipe", "ignore"] }).toString()) as typeof manifest;
      for (const entry of prior.versions) expect(manifest.versions).toContainEqual(entry);
    } catch (error) {
      if (String(error).includes("AssertionError")) throw error;
      // The first archive has no predecessor in HEAD.
    }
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
