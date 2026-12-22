import { createElement, Suspense, type ReactElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  calls: [] as string[],
  providerError: null as Error | null,
  providerResult: true,
}));

vi.mock("next/server", () => ({
  connection: async () => { m.calls.push("connection"); },
}));
vi.mock("@/lib/connections", () => ({
  connectionProviderAvailable: async (provider: string) => {
    m.calls.push(`connectionProviderAvailable:${provider}`);
    if (m.providerError) throw m.providerError;
    return m.providerResult;
  },
}));
vi.mock("@/lib/env", () => ({
  vercelIntegrationConfig: () => null,
  vercelSignInConfig: () => null,
}));
vi.mock("./settings-view", () => ({
  SettingsView: () => createElement("div", null, "settings"),
}));

import { SettingsView } from "./settings-view";
import SettingsPage from "./page";

type Element = ReactElement<Record<string, unknown>>;

function findElement(root: unknown, type: unknown): Element | null {
  if (!root || typeof root !== "object" || !("type" in root) || !("props" in root)) return null;
  const element = root as Element;
  if (element.type === type) return element;
  const children = element.props.children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = findElement(child, type);
    if (found) return found;
  }
  return null;
}

async function renderSuspenseChild(page: Element): Promise<Element> {
  const suspense = findElement(page, Suspense);
  expect(suspense, "SettingsPage must render the request-time child inside Suspense").not.toBeNull();
  const child = suspense!.props.children as Element;
  expect(typeof child.type, "Suspense must directly contain the request-time component").toBe("function");
  const pending = (child.type as (props: Record<string, unknown>) => Promise<Element>)(child.props);
  expect(pending).toBeInstanceOf(Promise);
  return pending;
}

beforeEach(() => {
  m.calls = [];
  m.providerError = null;
  m.providerResult = true;
});

it("SettingsPage defers Netlify availability to a Suspense child", async () => {
  for (const providerResult of [true, false]) {
    m.calls = [];
    m.providerResult = providerResult;
    const page = await SettingsPage() as Element;
    expect(m.calls, "SettingsPage itself must not read request-time or database state").toEqual([]);

    const rendered = await renderSuspenseChild(page);
    expect(m.calls).toEqual(["connection", "connectionProviderAvailable:netlify"]);
    expect(rendered.type).toBe(SettingsView);
    expect(rendered.props).toMatchObject({ netlifyAvailable: providerResult });
  }
});

it("the settings Suspense child fails the Netlify gate closed", async () => {
  m.providerError = new Error("database unavailable");
  const page = await SettingsPage() as Element;
  expect(m.calls, "SettingsPage itself must not read request-time or database state").toEqual([]);

  const rendered = await renderSuspenseChild(page);
  expect(m.calls).toEqual(["connection", "connectionProviderAvailable:netlify"]);
  expect(rendered.type).toBe(SettingsView);
  expect(rendered.props).toMatchObject({ netlifyAvailable: false });
});
