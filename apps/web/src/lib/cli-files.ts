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

export function readCliFile(name: string): Buffer | null {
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

export function cliResponse(name: string): Response {
  const bytes = readCliFile(name);
  if (!bytes) return new Response("Not found\n", { status: 404 });
  const type = name.endsWith(".sh") ? "text/x-shellscript" : name.endsWith(".md") ? "text/markdown" : "text/yaml";
  return new Response(new Uint8Array(bytes), { headers: { "content-type": `${type}; charset=utf-8`, "cache-control": "public, max-age=300", "x-content-type-options": "nosniff" } });
}
