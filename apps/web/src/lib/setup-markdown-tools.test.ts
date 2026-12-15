/** The tool lists and counts in setup.md come from the MCP registry, so adding a tool cannot leave the file stale. */
import { describe, expect, it, vi } from "vitest";
import { toolsFor } from "@/lib/mcp/tools";
import { setupMarkdown, setupToolNames } from "./setup-markdown";

vi.mock("@/lib/env", () => ({ appUrl: () => "https://spookyparticles.com" }));

const names = (scopes: string[]) => Object.keys(toolsFor({ userId: "t", via: "api_key", scopes, label: "t" } as Parameters<typeof toolsFor>[0]));
const line = () => setupMarkdown().split("\n").find((l) => l.startsWith("If you speak MCP"))!;
const quoted = (text: string) => [...text.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);

describe("setup.md MCP tool lists", () => {
  it("name exactly the registry's read, write and approve tools", () => {
    const read = names(["read"]);
    const write = names(["read", "write"]).filter((n) => !read.includes(n));
    const approve = names(["read", "write", "approve"]).filter((n) => !names(["read", "write"]).includes(n));
    expect(setupToolNames()).toEqual({ read, write, approve });
    const m = line().match(/read tools: (.*?)\. Write keys get .*? more: (.*?)\. Full control keys get .*? more: (.*?)\. One finding/)!;
    const [, readPart, writePart, approvePart] = m;
    expect(quoted(readPart)).toEqual(read);
    expect(quoted(writePart)).toEqual(write);
    expect(quoted(approvePart)).toEqual(approve);
  });
  it("spell the counts from the registry", () => {
    const n = setupToolNames();
    expect(n.write).toEqual(expect.arrayContaining(["report_break", "report_run_usage", "forum_open_pr", "update_alert_settings"]));
    expect(n.read).toEqual(expect.arrayContaining(["list_breaks", "get_alert_settings"]));
    const m = line().match(/^.*? (\w+(?:-\w+)?) read tools: .*Write keys get (\w+(?:-\w+)?) more: .*Full control keys get (\w+(?:-\w+)?) more:/)!;
    const num = (w: string) => { const small = ["zero","one","two","three","four","five","six","seven","eight","nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen","seventeen","eighteen","nineteen"]; const tens = ["","","twenty","thirty","forty","fifty","sixty","seventy","eighty","ninety"]; const [t, o] = w.toLowerCase().split("-"); return small.includes(t) ? small.indexOf(t) : tens.indexOf(t) * 10 + (o ? small.indexOf(o) : 0); };
    expect([num(m[1]), num(m[2]), num(m[3])]).toEqual([n.read.length, n.write.length, n.approve.length]);
  });
});
