import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

it("documents the exact two-line README badge block on the check-ins page", () => {
  const body = readFileSync(path.join(process.cwd(), "content/docs/check-ins.md"), "utf8");
  expect(body).toContain("## README badge");
  expect(body).toContain("[![spooky is watching](https://spookyparticles.com/b/<badgeSlug>.svg)](https://spookyparticles.com/s/<pageSlug>)\nThis repo is haunted by [Spooky](https://spookyparticles.com) 👻. If a job dies, the ghost knows.");
  expect(body).not.toMatch(/[–—]/);
});
