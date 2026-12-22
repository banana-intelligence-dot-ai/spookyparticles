// Copies the setup scripts from the repo into content/cli so the deploy can serve them (src/lib/cli-files.ts).
// `--write-pins` rewrites the sibling sha256 table and appends immutable archive entries. Never commit content/cli.
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(web, "../..");
export const FILES = {
  "spooky.sh": "scripts/spooky.sh",
  "install.sh": "scripts/agent-inbox/install.sh",
  "spooky-inbox.sh": "scripts/agent-inbox/spooky-inbox.sh",
  "spooky-fixer.sh": "scripts/agent-inbox/spooky-fixer.sh",
  "spooky-fix.yml": "scripts/agent-inbox/spooky-fix.yml",
  "SKILL.md": "skills/spooky/SKILL.md",
};
/** The siblings spooky.sh fetches and runs; each is pinned inside spooky.sh. */
export const PINNED = ["install.sh", "spooky-inbox.sh", "spooky-fixer.sh", "SKILL.md"];

export function pinBlock() {
  const lines = PINNED.map((n) => `${n}) echo ${createHash("sha256").update(readFileSync(path.join(root, FILES[n]))).digest("hex")} ;;`);
  return lines.join("\n    ");
}

export function withPins(source) {
  return source.replace(/(pin_for\(\) \{\n  case "\$1" in\n    )[\s\S]*?(\n  esac\n\})/, (_m, a, b) => a + pinBlock() + b);
}

function archiveCurrent() {
  const dir = path.join(root, "scripts/cli-archive");
  const manifestFile = path.join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  const pins = {};
  const save = (name, bytes) => {
    const sha = createHash("sha256").update(bytes).digest("hex");
    const target = path.join(dir, `${sha}-${name}`);
    if (existsSync(target)) {
      if (!readFileSync(target).equals(bytes)) throw new Error(`archive changed: ${target}`);
    } else writeFileSync(target, bytes);
    return sha;
  };
  for (const name of PINNED) pins[name] = save(name, readFileSync(path.join(root, FILES[name])));
  const script = save("spooky.sh", readFileSync(path.join(root, FILES["spooky.sh"])));
  if (!manifest.versions.some((entry) => entry.script === script)) {
    manifest.versions.push({ commit: "current", script, fetch: "sha256", pins });
    writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = path.join(root, FILES["spooky.sh"]);
  if (process.argv.includes("--write-pins")) {
    const src = readFileSync(file, "utf8");
    const next = withPins(src);
    if (next !== src) writeFileSync(file, next);
    archiveCurrent();
  } else {
    mkdirSync(path.join(web, "content/cli"), { recursive: true });
    for (const [name, from] of Object.entries(FILES)) copyFileSync(path.join(root, from), path.join(web, "content/cli", name));
    cpSync(path.join(root, "scripts/cli-archive"), path.join(web, "content/cli/archive"), { recursive: true });
  }
}
