import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildMcpToolSurface, MCP_TOOL_MAPPINGS } from "./consolidation";
import { toolsFor } from "./tools";

type SkillDocument = { file: string; text: string };

const root = path.resolve(process.cwd(), "../..");
const apiRoot = path.join(root, "apps/web/src/app/api/v1");
const skillDirectories = [path.join(root, "skills"), path.join(root, "apps/web/content/skills")];

function skillDocuments(): SkillDocument[] {
  return skillDirectories.flatMap((directory) => readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(directory, entry.name, "SKILL.md"))
    .map((file) => ({ file: path.relative(root, file), text: readFileSync(file, "utf8") })));
}

const actor = {
  userId: "skill-tool-test",
  via: "api_key",
  scopes: ["read", "write", "approve"],
  label: "test",
} as Parameters<typeof toolsFor>[0];
const legacy = toolsFor(actor);
const listed = buildMcpToolSurface(legacy).listed;
const registryNames = new Set([...Object.keys(legacy), ...Object.keys(listed)]);
const listedNames = new Set(Object.keys(listed));
const actionNames = new Set<string>(Object.values(MCP_TOOL_MAPPINGS).filter((mapping) => mapping !== null).map((mapping) => mapping.action));
const namedTool = /`([a-z][a-z0-9_]*)`|\btool\s+`?([a-z][a-z0-9_]*)`?/g;
const qualifiedTool = /\bmcp__spooky__([a-z][a-z0-9_]*)\b/g;
const actionCall = /`([a-z][a-z0-9_]*)`\s+(?:with\s+)?`?\{"action":/g;
const restCall = /(GET|POST|PATCH|DELETE)\s+(?:https:\/\/spookyparticles\.com)?(\/api\/v1\/(?:<[^>]+>|[^\s`;,)>])+)/g;

function routeFileFor(apiPath: string): string | null {
  const parts = apiPath.split("/").filter(Boolean).slice(2);
  let directory = apiRoot;
  for (const part of parts) {
    const exact = path.join(directory, part);
    if (existsSync(exact)) {
      directory = exact;
      continue;
    }
    if (!/^<[^>]+>$/.test(part)) return null;
    const dynamic = readdirSync(directory, { withFileTypes: true })
      .find((entry) => entry.isDirectory() && /^\[[^\]]+\]$/.test(entry.name));
    if (!dynamic) return null;
    directory = path.join(directory, dynamic.name);
  }
  const route = path.join(directory, "route.ts");
  return existsSync(route) ? route : null;
}

function problems(documents: SkillDocument[]): string[] {
  const found: string[] = [];
  for (const { file, text } of documents) {
    for (const match of text.matchAll(namedTool)) {
      const name = match[1] ?? match[2];
      if (registryNames.has(name) && !listedNames.has(name)) found.push(`${file}: unlisted MCP tool ${name}`);
    }
    for (const match of text.matchAll(qualifiedTool)) {
      if (!listedNames.has(match[1])) found.push(`${file}: unlisted MCP tool ${match[0]}`);
    }
    for (const match of text.matchAll(actionCall)) {
      if (!listedNames.has(match[1])) found.push(`${file}: unlisted MCP action tool ${match[1]}`);
    }

    for (const match of text.matchAll(restCall)) {
      const [, method, rawPath] = match;
      const apiPath = rawPath.split("?")[0].trim();
      const route = routeFileFor(apiPath);
      if (!route) {
        found.push(`${file}: REST route ${method} ${apiPath} does not exist`);
        continue;
      }
      if (!new RegExp(`export const ${method}\\b`).test(readFileSync(route, "utf8"))) {
        found.push(`${file}: REST route ${apiPath} does not export ${method}`);
      }
    }

    for (const name of listedNames) {
      const mention = new RegExp(`\\\`${name}\\\``, "g");
      for (const match of text.matchAll(mention)) {
        const lineStart = text.lastIndexOf("\n", match.index) + 1;
        const lineEnd = text.indexOf("\n", match.index);
        const line = text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd);
        const suffix = text.slice(match.index, lineEnd === -1 ? text.length : lineEnd);
        if (!line.includes(`MCP tool \`${name}\``) && !suffix.startsWith(`\`${name}\` with \``)) continue;
        const example = suffix.match(new RegExp(`^\\\`${name}\\\` with \\\`(\\{[^\\\`]+\\})\\\``));
        if (!example) {
          found.push(`${file}: ${name} has no inline action input`);
          continue;
        }
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(example[1]) as Record<string, unknown>;
        } catch {
          found.push(`${file}: ${name} has invalid JSON input`);
          continue;
        }
        const resolved = listed[name].resolve?.(input);
        if (!resolved) {
          found.push(`${file}: ${name} action ${String(input.action)} does not exist`);
          continue;
        }
        const validation = resolved.definition.validate(resolved.input);
        if (validation) found.push(`${file}: ${name} input fails validation: ${validation}`);
      }
    }
  }
  return found;
}

describe("public skill MCP tool names and REST routes", () => {
  const documents = skillDocuments();

  it("reads every public skill and copy", () => {
    expect(documents.map(({ file }) => file)).toContain("skills/spooky-checkin/SKILL.md");
    expect(problems(documents)).toEqual([]);
  });

  it("fails when a real but unlisted server tool is named as a tool", () => {
    for (const form of ["`open_items`", "tool open_items", "tool `open_items`"]) {
      expect(problems([{ file: "fixture/SKILL.md", text: form }]).join("\n"), form).toContain("unlisted MCP tool open_items");
    }
  });

  it("fails when an mcp__spooky__ name is not in the public list", () => {
    expect(problems([{ file: "fixture/SKILL.md", text: "mcp__spooky__open_items" }]).join("\n"))
      .toContain("unlisted MCP tool mcp__spooky__open_items");
    expect(problems([{ file: "fixture/SKILL.md", text: "mcp__spooky__breaks" }])).toEqual([]);
  });

  it("allows answer fields, ordinary words, and made-up English that is not named as a tool", () => {
    const answerWords = "finding_id waiting_on_run still_broken never_checked_in server_errors spend_pace";
    expect(problems([{ file: "fixture/SKILL.md", text: answerWords }])).toEqual([]);
    expect(problems([{ file: "fixture/SKILL.md", text: "Ask for help, then mute or unmute it. A made_up_English_word is harmless." }])).toEqual([]);
  });

  it("fails when an action is wrong", () => {
    const changed = documents.map((document) => document.file === "skills/spooky-deploy-alerts/SKILL.md"
      ? { ...document, text: document.text.replace('"action":"current"', '"action":"wrong"') }
      : document);
    expect(problems(changed).join("\n")).toContain("breaks action wrong does not exist");
  });

  it("fails when an input name is wrong", () => {
    const changed = documents.map((document) => document.file === "skills/spooky/SKILL.md"
      ? { ...document, text: document.text.replace('"action":"confirm","project":"owner/project"', '"action":"confirm","project_name":"owner/project"') }
      : document);
    expect(problems(changed).join("\n")).toContain("fixes input fails validation: Unexpected tool argument");
  });

  it("fails when a REST path is wrong", () => {
    const changed = documents.map((document) => document.file === "skills/spooky/SKILL.md"
      ? { ...document, text: document.text.replace("GET /api/v1/open", "GET /api/v1/not-real") }
      : document);
    expect(problems(changed).join("\n")).toContain("REST route GET /api/v1/not-real does not exist");
  });

  it("fails when a REST method is wrong", () => {
    const changed = documents.map((document) => document.file === "skills/spooky/SKILL.md"
      ? { ...document, text: document.text.replace("GET /api/v1/open", "PATCH /api/v1/open") }
      : document);
    expect(problems(changed).join("\n")).toContain("REST route /api/v1/open does not export PATCH");
  });
});
