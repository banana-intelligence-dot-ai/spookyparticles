import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");

// Each role: the size, line height and letter spacing the design asks for (DESIGN.md section 3).
const ROLES = {
  label: { px: 12, line: "1.4" },
  small: { px: 14, line: "1.5" },
  body: { px: 16, line: "1.65" },
  heading: { px: 20, line: "1.3" },
  title: { px: 48, line: "1.1", tracking: "-0.02em" },
  display: { px: 80, line: "1.02", tracking: "-0.025em" },
  readout: { px: 92 },
} as const;

/** Resolve `--name: value;` through var() chains, from :root and the @theme block. */
function resolve(name: string, depth = 0): string {
  const m = new RegExp(`^\\s*--${name}:\\s*([^;]+);`, "m").exec(css);
  if (!m || depth > 5) throw new Error(`missing --${name}`);
  const v = m[1].trim();
  const ref = /^var\(--([\w-]+)\)$/.exec(v);
  return ref ? resolve(ref[1], depth + 1) : v;
}

describe("type role tokens", () => {
  it("tokens-exist: all seven --text-* tokens exist with the sizes in DESIGN.md", () => {
    for (const [role, spec] of Object.entries(ROLES)) {
      expect(resolve(`text-${role}`), role).toBe(`${spec.px}px`);
      if ("line" in spec) expect(resolve(`text-${role}--line-height`), role).toBe(spec.line);
      if ("tracking" in spec) expect(resolve(`text-${role}--letter-spacing`), role).toBe(spec.tracking);
    }
  });

  it("tokens-compile: Tailwind emits a utility for each role", async () => {
    const { compile } = await import("tailwindcss");
    const root = /:root\s*\{[^}]*\}/.exec(css)![0];
    const theme = /@theme inline\s*\{[\s\S]*?\n\}/.exec(css)![0];
    const compiler = await compile(`${theme}\n@tailwind utilities;\n${root}`);
    const out = compiler.build(Object.keys(ROLES).map((r) => `text-${r}`));
    for (const [role, spec] of Object.entries(ROLES)) {
      const rule = new RegExp(`\\.text-${role}\\s*\\{([^}]*)\\}`).exec(out);
      expect(rule, `.text-${role} emitted`).not.toBeNull();
      expect(rule![1]).toContain("font-size");
      if ("line" in spec) expect(rule![1]).toMatch(/line-height/);
      if ("tracking" in spec) expect(rule![1]).toMatch(/letter-spacing/);
    }
  });
});
