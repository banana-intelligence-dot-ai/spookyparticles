import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const srcRoot = fileURLToPath(new URL("..", import.meta.url));
const webRoot = path.dirname(srcRoot);
const forbiddenFiles = new Set([
  path.join(srcRoot, "lib/http.ts"),
  path.join(srcRoot, "lib/agent-use.ts"),
]);

const configFile = ts.readConfigFile(path.join(webRoot, "tsconfig.json"), ts.sys.readFile);
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));

const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, webRoot);
if (parsedConfig.errors.length > 0) {
  throw new Error(parsedConfig.errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"));
}
const compilerOptions = parsedConfig.options;
const sourceExtension = /\.(?:tsx?|jsx?|mjs|cjs)$/;
const canonicalFileName = ts.sys.useCaseSensitiveFileNames
  ? (fileName: string) => fileName
  : (fileName: string) => fileName.toLowerCase();
const moduleResolutionCache = ts.createModuleResolutionCache(webRoot, canonicalFileName, compilerOptions);
const preProcessedFiles = new Map<string, ReturnType<typeof ts.preProcessFile>>();

type ResolvedImport = {
  dependency: string | null;
  isNextServerEntry: boolean;
  specifier: string;
};

const resolvedImports = new Map<string, ResolvedImport[]>();

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return sourceExtension.test(entry.name) ? [file] : [];
  });
}

function hasUseClientDirective(file: string): boolean {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false);
  const firstStatement = source.statements[0];
  return (
    firstStatement !== undefined &&
    ts.isExpressionStatement(firstStatement) &&
    ts.isStringLiteral(firstStatement.expression) &&
    firstStatement.expression.text === "use client"
  );
}

function clientEntriesUnder(root: string): string[] {
  return sourceFiles(root).filter(hasUseClientDirective);
}

function importsFrom(file: string): string[] {
  let preProcessedFile = preProcessedFiles.get(file);
  if (!preProcessedFile) {
    preProcessedFile = ts.preProcessFile(readFileSync(file, "utf8"), true, true);
    preProcessedFiles.set(file, preProcessedFile);
  }
  return preProcessedFile.importedFiles.map((importedFile) => importedFile.fileName);
}

function resolveImport(
  from: string,
  specifier: string,
  options: ts.CompilerOptions,
): { dependency: string | null; isNextServerEntry: boolean } {
  const resolved = ts.resolveModuleName(specifier, from, options, ts.sys, moduleResolutionCache).resolvedModule;
  const resolvedFile = resolved ? path.resolve(resolved.resolvedFileName) : null;
  const normalizedResolvedFile = resolvedFile?.replaceAll("\\", "/");
  const isNextServerEntry =
    specifier === "next/server" ||
    specifier === "next/server.js" ||
    normalizedResolvedFile?.includes("/node_modules/next/server") === true;

  return {
    dependency: !resolved || resolved.isExternalLibraryImport ? null : resolvedFile,
    isNextServerEntry,
  };
}

function resolvedImportsFrom(file: string, options: ts.CompilerOptions): ResolvedImport[] {
  let imports = resolvedImports.get(file);
  if (!imports) {
    imports = importsFrom(file).map((specifier) => ({ specifier, ...resolveImport(file, specifier, options) }));
    resolvedImports.set(file, imports);
  }
  return imports;
}

function violationFrom(
  entry: string,
  root = srcRoot,
  forbidden = forbiddenFiles,
  options = compilerOptions,
  visited = new Map<string, string[] | null>(),
): string | null {
  const visiting = new Set<string>();

  function visit(file: string): string[] | null {
    if (visited.has(file)) return visited.get(file) ?? null;
    if (forbidden.has(file)) {
      const violation = [file];
      visited.set(file, violation);
      return violation;
    }
    if (visiting.has(file)) return null;
    visiting.add(file);

    let violation: string[] | null = null;
    for (const { dependency, isNextServerEntry, specifier } of resolvedImportsFrom(file, options)) {
      if (isNextServerEntry) {
        violation = [file, specifier];
        break;
      }
      if (!dependency) continue;
      const dependencyViolation = visit(dependency);
      if (dependencyViolation) {
        violation = [file, ...dependencyViolation];
        break;
      }
    }
    visiting.delete(file);
    visited.set(file, violation);
    return violation;
  }

  const violation = visit(entry);
  return violation?.map((part) => (path.isAbsolute(part) ? path.relative(root, part) : part)).join(" -> ") ?? null;
}

describe("client import resolver", () => {
  let fixtureRoot: string;

  beforeEach(() => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), "client-import-guard-"));
    mkdirSync(path.join(fixtureRoot, "lib"));
    mkdirSync(path.join(fixtureRoot, "node_modules/next"), { recursive: true });
    writeFileSync(path.join(fixtureRoot, "lib/http.ts"), "export const http = true;\n");
    writeFileSync(path.join(fixtureRoot, "lib/agent-use.ts"), "export const agentUse = true;\n");
    writeFileSync(path.join(fixtureRoot, "node_modules/next/server.d.ts"), "export declare function after(): void;\n");
    writeFileSync(path.join(fixtureRoot, "bridge.ts"), 'import "next/server";\n');
  });

  afterEach(() => {
    rmSync(fixtureRoot, { force: true, recursive: true });
  });

  it.each([
    ["static imports", 'import "@/lib/http";\n', "lib/http.ts"],
    ["export-from declarations", 'export { agentUse } from "./lib/agent-use";\n', "lib/agent-use.ts"],
    ["dynamic imports", 'void import("@/lib/http");\n', "lib/http.ts"],
    ["commented dynamic imports", 'void import(/* comment */ "@/lib/http");\n', "lib/http.ts"],
    ["imports with options", 'void import("@/lib/http", { with: { type: "json" } });\n', "lib/http.ts"],
    ["TypeScript .js substitutions", 'import "@/lib/http.js";\n', "lib/http.ts"],
    ["require calls", 'require("./bridge");\n', "next/server"],
    ["next/server dynamic imports", 'void import("next/server");\n', "next/server"],
    ["next/server require calls", 'require("next/server");\n', "next/server"],
    ["next/server export-from declarations", 'export { after } from "next/server";\n', "next/server"],
    ["next/server.js dynamic imports", 'void import("next/server.js");\n', "next/server.js"],
    ["next/server.js require calls", 'require("next/server.js");\n', "next/server.js"],
    ["next/server.js export-from declarations", 'export { after } from "next/server.js";\n', "next/server.js"],
    ["aliases resolving to Next's server entry", 'import "next-server-entry";\n', "next-server-entry"],
  ])("follows %s", (_name, source, expected) => {
    const entry = path.join(fixtureRoot, "entry.ts");
    writeFileSync(entry, source);

    const fixtureForbiddenFiles = new Set([
      path.join(fixtureRoot, "lib/http.ts"),
      path.join(fixtureRoot, "lib/agent-use.ts"),
    ]);
    const fixtureCompilerOptions: ts.CompilerOptions = {
      ...compilerOptions,
      baseUrl: fixtureRoot,
      paths: {
        "@/*": ["*"],
        "next-server-entry": ["node_modules/next/server.d.ts"],
      },
    };
    expect(violationFrom(entry, fixtureRoot, fixtureForbiddenFiles, fixtureCompilerOptions)).toContain(expected);
  });

  it("checks .jsx client entries for next/server imports", () => {
    const fixtureSrc = path.join(fixtureRoot, "src");
    mkdirSync(fixtureSrc);
    const entry = path.join(fixtureSrc, "entry.jsx");
    writeFileSync(entry, '\"use client\";\nimport "next/server";\n');

    const clientEntries = clientEntriesUnder(fixtureSrc);
    expect(clientEntries).toEqual([entry]);
    expect(violationFrom(entry, fixtureSrc, new Set(), compilerOptions)).toContain("next/server");
  });
});

describe("client import boundary", () => {
  // This whole-repo graph scan needs headroom when the full suite runs in parallel.
  it("keeps server-only HTTP wiring out of every client graph", () => {
    const clientEntries = clientEntriesUnder(srcRoot);
    const visited = new Map<string, string[] | null>();
    const violations = clientEntries
      .map((file) => violationFrom(file, srcRoot, forbiddenFiles, compilerOptions, visited))
      .filter((violation): violation is string => Boolean(violation));
    expect(violations).toEqual([]);
  }, 30_000);
});
