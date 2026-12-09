import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "../..");
const alerts = join(root, "lib/alerts");
type File = { path: string; source: ts.SourceFile };

function sourceFile(path: string, text: string): File {
  const kind = /\.tsx$/.test(path) ? ts.ScriptKind.TSX : /\.jsx$/.test(path) ? ts.ScriptKind.JSX : /\.(?:js|mjs|cjs)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return { path, source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind) };
}

function sourceFiles(dir: string): File[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    if (!/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(entry.name) || /\.(?:test|spec)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(entry.name)) return [];
    return [sourceFile(path, readFileSync(path, "utf8"))];
  });
}

// The scans resolve a specifier for every import of every file in src. Resolution reads the disk, so each answer is kept:
// the same specifier from the same folder always resolves to the same file.
const resolved = new Map<string, string | null>();
function modulePath(file: File, specifier: string): string | null {
  if (!specifier.startsWith("@/") && !specifier.startsWith(".")) return specifier;
  const key = `${dirname(file.path)}\0${specifier}`;
  if (resolved.has(key)) return resolved.get(key)!;
  const answer = ts.resolveModuleName(specifier, file.path, {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowJs: true,
    baseUrl: root,
    paths: { "@/*": ["./*"] },
  }, ts.sys).resolvedModule?.resolvedFileName ?? null;
  resolved.set(key, answer);
  return answer;
}

const realPaths = new Map<string, string>();
function realModulePath(module: string): string {
  const known = realPaths.get(module);
  if (known !== undefined) return known;
  let found = module;
  if (!ts.sys.fileExists(module)) {
    for (const suffix of [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.cjs", "/index.mts", "/index.cts"]) {
      if (ts.sys.fileExists(module + suffix)) { found = module + suffix; break; }
    }
  }
  realPaths.set(module, found);
  return found;
}

function imports(file: File, module: string, exportedName?: string): string[] {
  const found: string[] = [];
  const check = (specifier: string, form: string) => {
    if (modulePath(file, specifier) === realModulePath(module)) found.push(form);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (clause?.name) check(node.moduleSpecifier.text, "default import");
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) check(node.moduleSpecifier.text, "namespace import");
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const element of clause.namedBindings.elements) {
          if (!exportedName || (element.propertyName ?? element.name).text === exportedName) check(node.moduleSpecifier.text, "named import");
        }
      }
      if (!clause) check(node.moduleSpecifier.text, "side effect import");
    }
    if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) check(node.moduleSpecifier.text, "re-export");
      else if (ts.isNamedExports(node.exportClause)) {
        for (const element of node.exportClause.elements) {
          if (!exportedName || (element.propertyName ?? element.name).text === exportedName) check(node.moduleSpecifier.text, "re-export");
        }
      }
    }
    if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteral(node.arguments[0])) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) check(node.arguments[0].text, "dynamic import");
      if (ts.isIdentifier(node.expression) && node.expression.text === "require") check(node.arguments[0].text, "require");
    }
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return found;
}

function functionName(node: ts.Node): string | undefined {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isFunctionDeclaration(parent)) return parent.name?.text;
    if (ts.isMethodDeclaration(parent)) return parent.name.getText();
    if (ts.isFunctionExpression(parent) || ts.isArrowFunction(parent)) return "other function";
  }
}

function transportCalls(file: File): string[] {
  const named = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of file.source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || modulePath(file, statement.moduleSpecifier.text) !== realModulePath(join(alerts, "transport"))) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const element of bindings.elements) named.add(element.name.text);
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (statement.importClause?.name) named.add(statement.importClause.name.text);
  }
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isIdentifier(node) && (named.has(node.text) || namespaces.has(node.text)) && functionName(node) !== "deliverToAll") {
      found.push("transport reference outside deliverToAll");
    }
    if (ts.isCallExpression(node) && node.arguments.length && ts.isStringLiteral(node.arguments[0]) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword || ts.isIdentifier(node.expression) && node.expression.text === "require") &&
      modulePath(file, node.arguments[0].text) === realModulePath(join(alerts, "transport")) && functionName(node) !== "deliverToAll") {
      found.push("transport import outside deliverToAll");
    }
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return found;
}

function emailClientImports(file: File): string[] {
  return [...imports(file, join(alerts, "email")), ...imports(file, "resend")];
}

const PERSON_CHANNEL_HOSTS = [
  { host: /^(?:[a-z0-9-]+\.)*ntfy\.[a-z0-9.-]+$/i },
  { host: /^hooks\.slack\.com$/i },
  { host: /^[a-z0-9.-]+\.webhook\.office\.com$/i },
  { host: /^[a-z0-9.-]+\.logic\.azure\.com$/i },
  { host: /^outlook\.office\.com$/i, path: /^\/webhook(?:\/|$)/i },
  { host: /^discord\.com$/i, path: /^\/api\/webhooks(?:\/|$)/i },
  { host: /^api\.resend\.com$/i },
];

function isPersonEndpoint(value: string): boolean {
  let url: URL;
  try { url = new URL(value); } catch { return PERSON_CHANNEL_HOSTS.some(({ host, path }) => !path && host.test(value)); }
  return PERSON_CHANNEL_HOSTS.some(({ host, path }) => host.test(url.hostname) && (!path || path.test(url.pathname)));
}

function directSends(file: File): string[] {
  const found: string[] = [];
  const alertPath = relative(alerts, file.path);
  const forbidsFetch = alertPath !== "transport.ts" && !alertPath.startsWith("..");
  const values = new Map<string, ts.Expression[]>();
  const channelRows = new Set<string>();
  const channelTargets = new Set<string>();
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      values.set(node.name.text, [...values.get(node.name.text) ?? [], node.initializer]);
      if (/\b(?:alertChannels|alert_channels)\b/.test(node.initializer.getText(file.source))) channelRows.add(node.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer &&
      /\b(?:alertChannels|alert_channels)\b/.test(node.initializer.getText(file.source))) {
      for (const element of node.name.elements) if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) channelRows.add(element.name.text);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) {
      values.set(node.left.text, [...values.get(node.left.text) ?? [], node.right]);
    }
    ts.forEachChild(node, collect);
  };
  collect(file.source);
  const collectRows = (node: ts.Node) => {
    if (ts.isForOfStatement(node) && ts.isIdentifier(node.expression) && channelRows.has(node.expression.text) &&
      ts.isVariableDeclarationList(node.initializer)) {
      for (const declaration of node.initializer.declarations) if (ts.isIdentifier(declaration.name)) channelRows.add(declaration.name.text);
    }
    ts.forEachChild(node, collectRows);
  };
  collectRows(file.source);
  const isChannel = (node: ts.Node, seen = new Set<string>()): boolean => {
    if (ts.isIdentifier(node)) {
      if (/^(?:alert)?channels?$/i.test(node.text) || channelRows.has(node.text)) return true;
      if (seen.has(node.text)) return false;
      const next = new Set(seen).add(node.text);
      return values.get(node.text)?.some((value) => isChannel(value, next)) ?? false;
    }
    if (ts.isElementAccessExpression(node) || ts.isPropertyAccessExpression(node)) return isChannel(node.expression, seen);
    return false;
  };
  const collectTargets = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer && isChannel(node.initializer)) {
      for (const element of node.name.elements) {
        const field = element.propertyName?.getText(file.source) ?? element.name.getText(file.source);
        if (["target", "url", "encryptedTarget"].includes(field) && ts.isIdentifier(element.name)) channelTargets.add(element.name.text);
      }
    }
    ts.forEachChild(node, collectTargets);
  };
  collectTargets(file.source);
  const isDeliveryUrl = (node: ts.Node, seen = new Set<string>()): boolean => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) &&
      isPersonEndpoint(node.text)) return true;
    if (ts.isIdentifier(node)) {
      if (channelTargets.has(node.text)) return true;
      if (seen.has(node.text)) return false;
      const next = new Set(seen).add(node.text);
      return values.get(node.text)?.some((value) => isDeliveryUrl(value, next)) ?? false;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const field = ts.isPropertyAccessExpression(node) ? node.name.text : ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : "";
      if (field === "encryptedTarget" || (field === "target" || field === "url") && isChannel(node.expression)) return true;
    }
    return ts.forEachChild(node, (child) => isDeliveryUrl(child, seen) ? true : undefined) ?? false;
  };
  const visit = (node: ts.Node) => {
    if (forbidsFetch && ts.isIdentifier(node) && node.text === "fetch") found.push("fetch reference outside transport");
    if (ts.isCallExpression(node) && (ts.isIdentifier(node.expression) && node.expression.text === "fetch" ||
      ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "fetch") &&
      node.arguments[0] && isDeliveryUrl(node.arguments[0])) found.push("direct delivery fetch");
    ts.forEachChild(node, visit);
  };
  visit(file.source);
  return found;
}

const fake = (name: string, text: string) => sourceFile(join(alerts, name), text);
const violations = (files: File[], rule: (file: File) => string[]) => files.flatMap((file) => rule(file).map((reason) => `${relative(root, file.path)}: ${reason}`));

describe("person delivery boundary", () => {
  const files = sourceFiles(root);
  // The whole-src scans walk every syntax node of every file. A file can only trip a rule if its text names the thing the rule looks for
  // (an import specifier must spell the module; the fetch rules look for an identifier called fetch), so other files skip the walk.
  // A file with a \u or \x escape could spell a specifier or identifier without the plain text, so it is always parsed.
  const mentioning = (pattern: RegExp, list: File[]) => list.filter((file) => pattern.test(file.source.text) || /\\[ux]/.test(file.source.text));

  it("scans every supported source extension and excludes test files", () => {
    const dir = mkdtempSync(join(tmpdir(), "person-guard-"));
    try {
      const extensions = ["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"];
      for (const extension of extensions) {
        writeFileSync(join(dir, `rogue.${extension}`), "fetch(channel.target);");
        writeFileSync(join(dir, `rogue.test.${extension}`), "fetch(channel.target);");
      }
      expect(sourceFiles(dir).map((file) => file.path).sort()).toEqual(extensions.map((extension) => join(dir, `rogue.${extension}`)).sort());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([
    './channels.js',
    '@/lib/alerts/channels',
  ])("resolves a forbidden channel import: %s", (specifier) => {
    expect(imports(fake("rogue.ts", `import { deliverToAll } from "${specifier}";`), join(alerts, "channels.ts"), "deliverToAll")).not.toEqual([]);
  });
  it("resolves a forbidden import through an index file", () => {
    const dir = mkdtempSync(join(tmpdir(), "person-guard-"));
    try {
      const module = join(dir, "lib/alerts/channels/index.ts");
      mkdirSync(dirname(module), { recursive: true });
      writeFileSync(module, "export function deliverToAll() {}");
      const rogue = sourceFile(join(dir, "lib/other/rogue.ts"), 'import { deliverToAll } from "../alerts/channels/index";');
      expect(imports(rogue, module, "deliverToAll")).not.toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows only person.ts to import deliverToAll", () => {
    expect(violations(mentioning(/channels/i, files.filter((file) => file.path !== join(alerts, "person.ts"))), (file) => imports(file, join(alerts, "channels"), "deliverToAll"))).toEqual([]);
    expect(violations(mentioning(/channels/i, files), (file) => imports(file, join(alerts, "channels"), "deliverTo"))).toEqual([]);
  });
  it.each([
    'import { deliverToAll as send } from "./channels";',
    'import * as channels from "./channels"; channels.deliverToAll("u", { subject: "x", text: "x" });',
    'export { deliverToAll as send } from "./channels";',
    'async function send() { return import("./channels"); }',
  ])("detects a forbidden deliverToAll import: %s", (text) => {
    expect(imports(fake("rogue.ts", text), join(alerts, "channels"), "deliverToAll")).not.toEqual([]);
  });
  it("detects an aliased direct delivery import", () => {
    expect(imports(fake("rogue.ts", 'import { deliverTo as send } from "./channels";'), join(alerts, "channels"), "deliverTo")).not.toEqual([]);
  });
  it("detects a direct delivery import in an app route", () => {
    const route = sourceFile(join(root, "app/api/rogue/route.ts"), 'import { deliverToAll } from "@/lib/alerts/channels";');
    expect(violations([route], (file) => imports(file, join(alerts, "channels"), "deliverToAll"))).not.toEqual([]);
  });

  it("allows only channels.ts to import transport", () => {
    expect(violations(mentioning(/transport/i, files.filter((file) => file.path !== join(alerts, "channels.ts"))), (file) => imports(file, join(alerts, "transport")))).toEqual([]);
  });
  it.each([
    'import { deliverTo as send } from "./transport";',
    'import * as transport from "./transport";',
    'export * from "./transport";',
    'void import("./transport");',
  ])("detects a forbidden transport import: %s", (text) => {
    expect(imports(fake("rogue.ts", text), join(alerts, "transport"))).not.toEqual([]);
  });

  it("allows transport calls in channels.ts only inside deliverToAll", () => {
    expect(transportCalls(files.find((file) => file.path === join(alerts, "channels.ts"))!)).toEqual([]);
  });
  it.each([
    'import { deliverTo as send } from "./transport"; function testChannel() { return send("email", "x", { subject: "x", text: "x" }); }',
    'import * as transport from "./transport"; function testChannel() { return transport.deliverTo("email", "x", { subject: "x", text: "x" }); }',
    'import { deliverTo } from "./transport"; function testChannel() { const send = deliverTo; return send("email", "x", { subject: "x", text: "x" }); }',
    'async function testChannel() { const transport = await import("./transport"); return transport.deliverTo("email", "x", { subject: "x", text: "x" }); }',
  ])("detects a transport call outside fan-out: %s", (text) => {
    expect(transportCalls(fake("channels.ts", text))).not.toEqual([]);
  });

  it("keeps email client imports in transport.ts and email.ts across src", () => {
    const outside = files.filter((file) => ![join(alerts, "transport.ts"), join(alerts, "email.ts")].includes(file.path));
    expect(violations(mentioning(/email|resend/i, outside), emailClientImports)).toEqual([]);
  });
  it("keeps a file with an escaped forbidden import in the scan, and the guard catches it", () => {
    const rogue = sourceFile(join(root, "lib/rogue.ts"), 'import { Client } from "\\u0072esend";');
    expect(mentioning(/email|resend/i, [rogue])).toEqual([rogue]);
    expect(violations(mentioning(/email|resend/i, [rogue]), emailClientImports)).not.toEqual([]);
  });
  it("detects a Resend import in another lib module", () => {
    const module = sourceFile(join(root, "lib/rogue.ts"), 'import { Resend } from "resend";');
    expect(violations([module], emailClientImports)).not.toEqual([]);
  });
  // Generic fetch calls are allowed outside alerts; this guard also recognizes channel-target URL flows across src.
  it("keeps direct delivery fetches in transport.ts across src", () => {
    expect(violations(mentioning(/fetch/, files.filter((file) => file.path !== join(alerts, "transport.ts"))), directSends)).toEqual([]);
  });
  it.each([
    'fetch("https://ntfy.sh/topic", { method: "POST" });',
    'fetch(`https://ntfy.sh/${topic}`, { method: "POST" });',
    'fetch("https://hooks.slack.com/services/example", { method: "POST" });',
    'fetch("https://tenant.webhook.office.com/example", { method: "POST" });',
    'fetch("https://outlook.office.com/webhook/example", { method: "POST" });',
    'fetch("https://tenant.logic.azure.com/workflows/example", { method: "POST" });',
    'fetch("https://discord.com/api/webhooks/example", { method: "POST" });',
    'fetch("https://api.resend.com/emails", { method: "POST" });',
    'fetch(channel.target, { method: "POST" });',
    'const url = new URL(channel.url); fetch(url);',
    'const target = decrypt(row.encryptedTarget); fetch(target);',
    'const channels = await db.select().from(schema.alertChannels); fetch(channels[0].url);',
    'const rows = await db.select().from(schema.alertChannels); for (const row of rows) fetch(row.url);',
    'const rows = await db.select().from(schema.alertChannels); const row = rows[0]; fetch(row.url);',
    'const { target: destination } = channel; fetch(destination);',
    'const send = fetch; send(url);',
    'globalThis.fetch(url);',
  ])("detects a direct send outside transport: %s", (text) => {
    expect(directSends(fake("rogue.ts", text))).not.toEqual([]);
  });
  it("allows unrelated fetch calls", () => {
    expect(directSends(sourceFile(join(root, "app/api/rogue/route.ts"), 'const url = "https://api.example.com/items"; fetch(url);'))).toEqual([]);
    expect(directSends(sourceFile(join(root, "app/api/rogue/route.ts"), 'fetch("https://api.example.com/ntfy.sh");'))).toEqual([]);
    expect(directSends(sourceFile(join(root, "app/api/rogue/route.ts"), 'const rows = await db.select().from(schema.alertChannels); fetch(other.url);'))).toEqual([]);
  });
});
