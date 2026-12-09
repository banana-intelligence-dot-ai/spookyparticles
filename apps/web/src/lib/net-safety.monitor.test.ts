import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MONITOR_HEADER, MONITOR_USER_AGENT, monitorHeaders } from "./net-safety";

describe("monitorHeaders", () => {
  it("always sets the one User-Agent and the monitor header, whatever the caller passed", () => {
    const h = monitorHeaders({ accept: "application/json", "User-Agent": "other/1.0", "X-Spooky-Monitor": "0" });
    expect(h).toEqual({ accept: "application/json", "user-agent": MONITOR_USER_AGENT, [MONITOR_HEADER]: "1" });
  });
  it("matches what /bot and /agents.md publish", () => {
    const bot = readFileSync(path.join(process.cwd(), "content/bot.md"), "utf8");
    const agents = readFileSync(path.join(process.cwd(), "src/app/agents.md/route.ts"), "utf8");
    for (const doc of [bot, agents]) {
      expect(doc).toContain(`User-Agent: ${MONITOR_USER_AGENT}`);
      expect(doc).toContain("X-Spooky-Monitor: 1");
    }
  });
});
