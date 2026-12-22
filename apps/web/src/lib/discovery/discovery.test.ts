import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "typescript";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/actor";
import { toolsFor } from "@/lib/mcp/tools";
import { PUBLIC_API_REGISTRY, openApiDocument } from "./openapi";
import { mcpServerCard } from "./mcp-card";

const mocks = vi.hoisted(() => ({
  connection: vi.fn(async () => undefined),
  after: vi.fn<(callback: () => Promise<void>) => void>(),
  afterCallbacks: [] as (() => Promise<void>)[],
  recordUsage: vi.fn(async () => undefined),
  track: vi.fn(),
  findApiKeyOwnerByHash: vi.fn(),
}));

vi.mock("next/server", () => ({ connection: mocks.connection, after: mocks.after }));
vi.mock("@/lib/analytics/usage", () => ({ recordUsage: mocks.recordUsage }));
vi.mock("@/lib/api-keys", () => ({
  findApiKeyByHash: vi.fn(),
  findApiKeyOwnerByHash: mocks.findApiKeyOwnerByHash,
  listApiKeys: vi.fn(),
  createApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
}));
vi.mock("@vercel/analytics/server", () => ({ track: mocks.track }));

import { GET as getOpenApi } from "@/app/openapi.json/route";
import { GET as getMcpCard } from "@/app/.well-known/mcp.json/route";
import { GET as getAgentsMarkdown } from "@/app/agents.md/route";
import { GET as getLlmsText } from "@/app/llms.txt/route";

const origin = "https://spookyparticles.com";
const request = (path: string, init?: RequestInit) => new Request(`${origin}${path}`, init);
const methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? routeFiles(path) : entry.name === "route.ts" ? [path] : [];
  });
}

function routeSurface(): Record<string, string[]> {
  const root = join(process.cwd(), "src/app/api/v1");
  return Object.fromEntries(routeFiles(root).map((file) => {
    const source = readFileSync(file, "utf8");
    const suffix = relative(root, file)
      .replace(/\/route\.ts$/, "")
      .replace(/\[([^\]]+)\]/g, "{$1}")
      .replace(/\\/g, "/");
    const path = `/api/v1${suffix ? `/${suffix}` : ""}`;
    const exported = methods.filter((method) => new RegExp(`export\\s+(?:const\\s+|async\\s+function\\s+)${method}\\b`).test(source));
    return [path, [...exported].sort()];
  }));
}

function operationFacts(source: string, method: string): { readsJson: boolean; requiresActor: boolean; successStatuses: number[] } {
  const file = ts.createSourceFile("route.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const localFunctions = new Map<string, ts.Node>();
  let exported: ts.Expression | undefined;

  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) localFunctions.set(statement.name.text, statement);
    if (!ts.isVariableStatement(statement)) continue;
    const isExported = statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
      localFunctions.set(declaration.name.text, declaration.initializer);
      if (isExported && declaration.name.text === method) exported = declaration.initializer;
    }
  }

  if (!exported) throw new Error(`Missing ${method} export`);
  const facts = { readsJson: false, requiresActor: false, successStatuses: new Set<number>() };
  const visited = new Set<ts.Node>();
  const visit = (node: ts.Node) => {
    if (visited.has(node)) return;
    visited.add(node);
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression)) {
        if (node.expression.text === "requireActor") facts.requiresActor = true;
        if (node.expression.text === "json") {
          const options = node.arguments[1];
          if (options && ts.isObjectLiteralExpression(options)) {
            const status = options.properties.find((property): property is ts.PropertyAssignment =>
              ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "status");
            if (status && ts.isNumericLiteral(status.initializer) && Number(status.initializer.text) < 400) {
              facts.successStatuses.add(Number(status.initializer.text));
            }
          }
        }
        const local = localFunctions.get(node.expression.text);
        if (local) visit(local);
      }
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "json") facts.readsJson = true;
    }
    if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "deviceHandlers") {
      if (["start", "token", "approve"].includes(node.name.text)) facts.readsJson = true;
      if (["lookup", "approve"].includes(node.name.text)) facts.requiresActor = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(exported);
  return { readsJson: facts.readsJson, requiresActor: facts.requiresActor, successStatuses: [...facts.successStatuses].length ? [...facts.successStatuses] : [200] };
}

type RegistryOperation = {
  auth: "none" | "bearer";
  query?: readonly unknown[];
  requestBody?: { required: boolean; content: { "application/json": { schema: {
    properties?: Record<string, { type: string | readonly string[] }>;
    required?: readonly string[];
  } } } };
  responses?: Record<string, unknown>;
};

const operationAt = (method: string, path: string) =>
  (PUBLIC_API_REGISTRY[path as keyof typeof PUBLIC_API_REGISTRY] as Record<string, RegistryOperation>)[method.toLowerCase()];

const bodyOperations: Record<string, readonly string[]> = {
  "POST /api/v1/agent-first": ["on"],
  "PATCH /api/v1/alert-settings": [],
  "POST /api/v1/alarms": ["project", "check"],
  "DELETE /api/v1/alarms": ["project", "check"],
  "POST /api/v1/alert-channels": ["kind", "target"],
  "PATCH /api/v1/alert-channels/{id}": ["project"],
  "POST /api/v1/api-keys": [],
  "POST /api/v1/breaks": ["what", "howToSee", "noticedBy"],
  "POST /api/v1/checkins": ["name"],
  "POST /api/v1/checkins/claim": ["code"],
  "POST /api/v1/checkins/unclaimed": ["name"],
  "PATCH /api/v1/checkins/{id}": [],
  "POST /api/v1/checkins/{id}/public-status": ["on"],
  "POST /api/v1/checkins/usage": ["pingId", "source", "matchedBy", "model", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "sessionRef"],
  "POST /api/v1/checks/{id}/merge/decline": ["note"],
  "POST /api/v1/checks/{id}/report": ["outcome"],
  "POST /api/v1/connections/{id}/read": [],
  "POST /api/v1/delete": ["confirmEmail"],
  "POST /api/v1/device/approve": ["userCode", "approve"],
  "POST /api/v1/device/start": ["client", "machine"],
  "POST /api/v1/device/token": ["deviceCode"],
  "POST /api/v1/expirations": ["kind", "name", "expiresOn"],
  "PATCH /api/v1/expirations/{id}": [],
  "POST /api/v1/findings/{id}": ["status"],
  "POST /api/v1/forum/posts": ["kind", "title", "body"],
  "PATCH /api/v1/forum/posts/{id}": ["status"],
  "POST /api/v1/help": ["messages"],
  "POST /api/v1/incidents/ignore": ["key"],
  "DELETE /api/v1/incidents/ignore": ["key"],
  "POST /api/v1/incidents/send": ["project", "what"],
  "PUT /api/v1/me/marketing": ["optIn"],
  "POST /api/v1/mutes": ["project"],
  "DELETE /api/v1/mutes": ["project"],
  "POST /api/v1/notices/clear": [],
  "DELETE /api/v1/notices/clear": [],
  "POST /api/v1/public-feed": ["on"],
  "POST /api/v1/quiet": ["start", "end", "reason"],
  "DELETE /api/v1/quiet": ["id"],
  "POST /api/v1/services": ["project", "service"],
  "POST /api/v1/vendors/{vendorKey}/scope": ["scope"],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.afterCallbacks.length = 0;
  mocks.after.mockImplementation((callback) => { mocks.afterCallbacks.push(callback); });
  vi.stubEnv("VERCEL_ENV", "");
});

describe("public API registry", () => {
  it("requires confirmation for bearer account deletion and makes the connection read body optional", () => {
    const deletion = operationAt("POST", "/api/v1/delete").requestBody;
    expect(deletion?.content["application/json"].schema.required ?? []).toContain("confirmEmail");
    expect(operationAt("POST", "/api/v1/connections/{id}/read").requestBody?.required).toBe(false);
  });
  it("matches every exported /api/v1 route method in both directions", () => {
    const actual = routeSurface();
    const registered = Object.fromEntries(Object.entries(PUBLIC_API_REGISTRY).map(([path, operations]) => [
      path,
      Object.keys(operations).map((method) => method.toUpperCase()).sort(),
    ]));
    expect(registered).toEqual(actual);
  });

  it("derives the OpenAPI operations, summaries, auth, and query parameters from the registry", () => {
    expect(openApiDocument.openapi).toBe("3.1.0");
    expect(openApiDocument.servers).toEqual([{ url: origin }]);
    expect(openApiDocument.info.description).toContain(`${origin}/agents.md`);
    expect(openApiDocument.info.description).toContain(`${origin}/setup.md`);

    for (const [path, operations] of Object.entries(PUBLIC_API_REGISTRY)) {
      for (const [method, entry] of Object.entries(operations)) {
        const operation = openApiDocument.paths[path][method];
        expect(operation.summary).toBe(entry.summary);
        expect(operation.security).toEqual(entry.auth === "none" ? [] : [{ bearerAuth: [] }]);
        expect(operation.parameters?.filter((parameter) => parameter.in === "query").map((parameter) => parameter.name) ?? [])
          .toEqual(entry.query?.map((parameter) => parameter.name) ?? []);
      }
    }
  });

  it("keeps bearer auth aligned with whether each operation requires an actor", () => {
    const keyless = Object.entries(PUBLIC_API_REGISTRY).flatMap(([path, operations]) =>
      Object.entries(operations).filter(([, entry]) => entry.auth === "none").map(([method]) => `${method.toUpperCase()} ${path}`));
    expect(keyless.sort()).toEqual([
      "GET /api/v1/demo",
      "GET /api/v1/demo/confirm",
      "GET /api/v1/demo/incidents",
      "POST /api/v1/device/start",
      "POST /api/v1/device/token",
      "POST /api/v1/checkins/unclaimed",
      "GET /api/v1/public/fixes",
    ].sort());

    const root = join(process.cwd(), "src/app/api/v1");
    for (const [path, routeMethods] of Object.entries(routeSurface())) {
      const relativePath = path.replace("/api/v1", "").replace(/\{([^}]+)\}/g, "[$1]");
      const source = readFileSync(join(root, relativePath, "route.ts"), "utf8");
      for (const method of routeMethods) {
        const { requiresActor } = operationFacts(source, method);
        expect(operationAt(method, path).auth, `${method} ${path}`).toBe(requiresActor ? "bearer" : "none");
      }
    }
  });

  it("describes every JSON request body with its required fields", () => {
    const root = join(process.cwd(), "src/app/api/v1");
    const bodyReaders = Object.entries(routeSurface()).flatMap(([path, routeMethods]) => {
      const relativePath = path.replace("/api/v1", "").replace(/\{([^}]+)\}/g, "[$1]");
      const source = readFileSync(join(root, relativePath, "route.ts"), "utf8");
      return routeMethods.flatMap((method) => operationFacts(source, method).readsJson ? [`${method} ${path}`] : []);
    });
    expect(Object.keys(bodyOperations).sort()).toEqual(bodyReaders.sort());

    const registeredBodies = Object.entries(PUBLIC_API_REGISTRY).flatMap(([path, operations]) =>
      Object.entries(operations).flatMap(([method, entry]) =>
        (entry as RegistryOperation).requestBody ? [`${method.toUpperCase()} ${path}`] : []));
    expect(registeredBodies.sort()).toEqual(Object.keys(bodyOperations).sort());

    for (const [operation, required] of Object.entries(bodyOperations)) {
      const [method, path] = operation.split(" ");
      const requestBody = operationAt(method, path).requestBody;
      expect(requestBody, operation).toBeDefined();
      expect(requestBody?.required, operation).toBe(![
        "POST /api/v1/connections/{id}/read",
        "POST /api/v1/api-keys",
        "PATCH /api/v1/checkins/{id}",
        "PATCH /api/v1/expirations/{id}",
      ].includes(operation));
      expect(requestBody?.content["application/json"].schema.required ?? [], operation).toEqual(required);
    }
  });

  it("allows null to clear an alert channel project", () => {
    const schema = operationAt("PATCH", "/api/v1/alert-channels/{id}").requestBody?.content["application/json"].schema;
    expect(schema?.properties?.project?.type).toEqual(["string", "null"]);
  });

  it("publishes the route success status plus applicable 400 and 401 responses", () => {
    const root = join(process.cwd(), "src/app/api/v1");
    const successStatuses = new Map<string, number[]>();
    for (const [path, routeMethods] of Object.entries(routeSurface())) {
      const relativePath = path.replace("/api/v1", "").replace(/\{([^}]+)\}/g, "[$1]");
      const source = readFileSync(join(root, relativePath, "route.ts"), "utf8");
      for (const method of routeMethods) successStatuses.set(`${method} ${path}`, operationFacts(source, method).successStatuses);
    }

    for (const [path, operations] of Object.entries(PUBLIC_API_REGISTRY)) {
      for (const [method, entry] of Object.entries(operations)) {
        const key = `${method.toUpperCase()} ${path}`;
        const operation = entry as RegistryOperation;
        const statuses = Object.keys(operation.responses ?? {}).sort();
        const expected = (successStatuses.get(key) ?? []).map(String);
        if (operation.requestBody || operation.query?.length) expected.push("400");
        if (operation.auth === "bearer") expected.push("401");
        expect(statuses, key).toEqual(expected.sort());
      }
    }
  });
});

describe("discovery routes", () => {
  it("serves OpenAPI JSON without caching or sensitive examples", async () => {
    const response = await getOpenApi(request("/openapi.json"));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual(openApiDocument);
    expect(JSON.stringify(body)).not.toMatch(/sp_[A-Za-z0-9]|example.*key|user data/i);
  });

  it("serves a small MCP card with tool names derived from the live definitions", async () => {
    const response = await getMcpCard(request("/.well-known/mcp.json"));
    const body = await response.json();
    const actor: Actor = { userId: "discovery", via: "api_key", scopes: ["read", "write", "approve"], label: "discovery" };
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual(mcpServerCard);
    expect(body.mcp).toEqual({
      endpoint: `${origin}/api/mcp`,
      transport: "streamable-http",
      auth: { type: "bearer", setup: `${origin}/setup.md` },
    });
    expect(body.demo).toEqual({ endpoint: `${origin}/api/mcp/demo`, auth: "none" });
    expect(body.tools).toEqual(Object.keys(toolsFor(actor)).sort());
    expect(body.links).toEqual({
      agents: `${origin}/agents.md`,
      openapi: `${origin}/openapi.json`,
      setup: `${origin}/setup.md`,
    });
  });

  it.each([
    ["OpenAPI", getOpenApi, "/openapi.json"],
    ["MCP card", getMcpCard, "/.well-known/mcp.json"],
  ])("defers one anonymous discovery count for %s", async (_name, handler, path) => {
    vi.stubEnv("VERCEL_ENV", "production");
    await handler(request(path, { headers: { authorization: "Bearer ignored", "user-agent": "ClaudeBot/1.0" } }));
    expect(mocks.afterCallbacks).toHaveLength(1);
    expect(mocks.findApiKeyOwnerByHash).not.toHaveBeenCalled();
    expect(mocks.track).not.toHaveBeenCalled();
    await mocks.afterCallbacks[0]();
    expect(mocks.recordUsage).toHaveBeenCalledWith({
      event: "agent_use",
      userId: null,
      props: { door: "discovery", agent: "claude", who: "anonymous" },
    });
  });

  it.each([
    ["notrack", "/openapi.json?notrack=1", {}],
    ["monitor header", "/openapi.json", { "x-spooky-monitor": "1" }],
    ["monitor agent", "/.well-known/mcp.json", { "user-agent": "SpookyParticles-Monitor/1.0" }],
  ])("keeps the %s counting skip", async (_name, path, headers) => {
    vi.stubEnv("VERCEL_ENV", "production");
    const handler = path.includes("mcp.json") ? getMcpCard : getOpenApi;
    await handler(request(path, { headers }));
    expect(mocks.after).not.toHaveBeenCalled();
  });

  it("names both discovery files and the cache and recompute limits for the anonymized keyless fix list", async () => {
    for (const response of [await getAgentsMarkdown(request("/agents.md")), await getLlmsText(request("/llms.txt"))]) {
      const body = await response.text();
      expect(body).toContain("/openapi.json");
      expect(body).toContain("/.well-known/mcp.json");
      expect(body).toContain("GET /api/v1/public/fixes");
      expect(body).toMatch(/real, anonymized data with no key/i);
      expect(body).toMatch(/responses may be cached for up to 6 minutes/i);
      expect(body).toMatch(/recomputes up to 200 accounts/i);
      expect(body).toMatch(/fixes Spooky confirmed across accounts that left the public feed on/i);
      expect(body).not.toContain("first-page");
    }
  });
});
