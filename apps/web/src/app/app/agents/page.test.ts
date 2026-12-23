import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => undefined }));
vi.mock("./agents-view", () => ({ AgentsView: () => null }));
import AgentsPage from "./page";

/** Runs the request-time part of the page and returns the props sent to the browser. */
async function sent() {
  const page = AgentsPage() as ReactElement<{ children: ReactElement<{ children: ReactElement }> }>;
  const request = page.props.children.props.children as ReactElement & { type: () => Promise<ReactElement<Record<string, ReactNode>>> };
  return (await request.type()).props;
}
afterEach(() => vi.unstubAllEnvs());

it("sends nothing about the Claude setup unless the setting is exactly 1", async () => {
  for (const value of [undefined, "", "0", "true"]) {
    vi.stubEnv("CLAUDE_SETUP_OPEN", value);
    expect(Object.keys(await sent())).toEqual([]);
  }
  vi.stubEnv("CLAUDE_SETUP_OPEN", "1");
  expect(isValidElement((await sent()).extra)).toBe(true);
});
