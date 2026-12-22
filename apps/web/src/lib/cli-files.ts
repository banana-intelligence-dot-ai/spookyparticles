/**
 * The setup scripts agents download from the site (spooky.sh and the files it fetches). One copy:
 * the files in scripts/ and skills/. `npm run sync:cli` copies them into content/cli for the deploy
 * (Vercel's root is apps/web); in a checkout, they are read from the repo itself.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Served name -> path from the repo root. The only files this serves. */
export const CLI_FILES: Record<string, string> = {
  "spooky.sh": "scripts/spooky.sh",
  "install.sh": "scripts/agent-inbox/install.sh",
  "spooky-inbox.sh": "scripts/agent-inbox/spooky-inbox.sh",
  "spooky-fixer.sh": "scripts/agent-inbox/spooky-fixer.sh",
  "spooky-fix.yml": "scripts/agent-inbox/spooky-fix.yml",
  "SKILL.md": "skills/spooky/SKILL.md",
};

const FROZEN: Record<string, string> = {
  "install.sh": "5d7a5e0d87cf13e9aeeb44a6e31db1580b57c731b252539f87a89fa7919a227f",
  "spooky-inbox.sh": "e8ae42c9fac094faf501105f6a1200a314f80b744441f05fd5541f543892e677",
  "spooky-fixer.sh": "116a639c10cacbf7a9bc862f28da839099bd67e20bf87918ee7ce85ea5e90812",
  "SKILL.md": "6a92952107ccc2099ecc63d3b31503020ae6c09163f5cadd58f5d895fd54bf7b",
};

function archiveFile(name: string): Buffer | null {
  const cwd = process.cwd();
  for (const dir of [path.join(cwd, "content/cli/archive"), path.join(/*turbopackIgnore: true*/ cwd, "../../scripts/cli-archive")]) {
    const manifestPath = path.join(dir, "manifest.json");
    if (!existsSync(/*turbopackIgnore: true*/ manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(/*turbopackIgnore: true*/ manifestPath, "utf8")) as { versions: { script: string; pins: Record<string, string> }[] };
    const allowed = manifest.versions.some((v) => `${v.script}-spooky.sh` === name || Object.entries(v.pins).some(([part, sha]) => `${sha}-${part}` === name));
    if (!allowed) return null;
    const file = path.join(dir, name);
    if (!existsSync(/*turbopackIgnore: true*/ file)) return null;
    const bytes = readFileSync(/*turbopackIgnore: true*/ file);
    if (createHash("sha256").update(bytes).digest("hex") !== name.slice(0, 64)) return null;
    return bytes;
  }
  return null;
}

export function readCliFile(name: string): Buffer | null {
  if (/^[a-f0-9]{64}-(?:spooky\.sh|install\.sh|spooky-inbox\.sh|spooky-fixer\.sh|SKILL\.md)$/.test(name)) return archiveFile(name);
  if (Object.hasOwn(FROZEN, name)) return archiveFile(`${FROZEN[name]}-${name}`);
  if (!Object.hasOwn(CLI_FILES, name)) return null;
  const cwd = process.cwd();
  // The deploy reads content/cli (traced per route in next.config.ts). The repo path is the checkout fallback
  // for dev and tests; turbopackIgnore keeps it from making the bundler trace the whole project.
  for (const p of [path.join(cwd, "content/cli", name), path.join(/*turbopackIgnore: true*/ cwd, "../..", CLI_FILES[name])]) {
    if (existsSync(/*turbopackIgnore: true*/ p)) return readFileSync(/*turbopackIgnore: true*/ p);
  }
  return null;
}

export function cliSha256(name: string): string {
  const bytes = readCliFile(name);
  if (!bytes) throw new Error(`cli file missing: ${name}`);
  return createHash("sha256").update(bytes).digest("hex");
}

export function currentPartSha256(name: string): string {
  if (!Object.hasOwn(CLI_FILES, name)) throw new Error(`unknown cli file: ${name}`);
  const cwd = process.cwd();
  for (const file of [path.join(cwd, "content/cli", name), path.join(/*turbopackIgnore: true*/ cwd, "../..", CLI_FILES[name])]) {
    if (existsSync(/*turbopackIgnore: true*/ file)) return createHash("sha256").update(readFileSync(/*turbopackIgnore: true*/ file)).digest("hex");
  }
  throw new Error(`cli file missing: ${name}`);
}

export function cliResponse(name: string): Response {
  const bytes = readCliFile(name);
  if (!bytes) return new Response("Not found\n", { status: 404 });
  const type = name.endsWith(".sh") ? "text/x-shellscript" : name.endsWith(".md") ? "text/markdown" : "text/yaml";
  return new Response(new Uint8Array(bytes), { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
}
