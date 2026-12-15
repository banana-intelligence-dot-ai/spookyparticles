/**
 * Guards for #102. Every deliverToPerson call in src names its class, so no notice reaches a person
 * without the needs_me gate deciding. The new migration only adds columns. Both fail on master.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "../..");
const CLASSES = new Set(["needs_you", "recovered", "update", "test"]);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
  });
}

/** Each deliverToPerson call: where, and the class it passes (a string literal, an identifier, or missing). */
function calls(path: string): { at: string; cls: string | null }[] {
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: { at: string; cls: string | null }[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "deliverToPerson") {
      const ctx = n.arguments[2];
      let cls: string | null = null;
      if (ctx && ts.isObjectLiteralExpression(ctx)) {
        const prop = ctx.properties.find((p): p is ts.PropertyAssignment | ts.ShorthandPropertyAssignment =>
          (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText(sf) === "class");
        if (prop) cls = ts.isPropertyAssignment(prop) ? prop.initializer.getText(sf) : "class";
      }
      out.push({ at: `${path.slice(src.length + 1)}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`, cls });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

describe("needs_me guards", () => {
  it("every deliverToPerson call passes an explicit class", () => {
    const all = files(src).flatMap(calls);
    expect(all.length).toBeGreaterThanOrEqual(10);
    const missing = all.filter((c) => c.cls === null).map((c) => c.at);
    expect(missing).toEqual([]);
    const badLiteral = all.filter((c) => c.cls?.startsWith('"') && !CLASSES.has(c.cls.slice(1, -1))).map((c) => c.at);
    expect(badLiteral).toEqual([]);
  });

  it("the notify_level migration only adds columns", () => {
    const dir = join(src, "../drizzle");
    const mine = readdirSync(dir).filter((f) => f.endsWith(".sql")).map((f) => ({ f, sql: readFileSync(join(dir, f), "utf8") })).filter((m) => m.sql.includes("notify_level"));
    expect(mine.map((m) => m.f)).toHaveLength(1);
    const statements = mine[0].sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
    expect(statements).toHaveLength(3);
    for (const s of statements) expect(s).toMatch(/^ALTER TABLE "alert_settings" ADD COLUMN "[a-z_]+" (text|boolean) DEFAULT .+ NOT NULL;$/);
    expect(mine[0].sql).not.toMatch(/\b(DROP|RENAME|DELETE|UPDATE|TRUNCATE)\b/i);
  });
});
