import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";

const m = vi.hoisted(() => ({ where: [] as unknown[], resyncConnection: vi.fn() }));
vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/link", () => ({ default: (props: { href: string; children: string }) => createElement("a", { href: props.href }, props.children) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/auth", () => ({ getAuth: () => ({ api: { getSession: async () => ({ user: { id: "u1" } }) } }) }));
vi.mock("@/components/copy-button", () => ({ CopyButton: () => createElement("button", null, "Copy") }));
vi.mock("@/lib/checkins", () => ({ pingUrlFor: () => "private-url" }));
vi.mock("@/lib/connection-resync", () => ({ resyncConnection: m.resyncConnection }));
vi.mock("@/lib/vercel-install-checkins", () => ({
  INSTALL_REF_PREFIX: "vercel-install:", MAX_INSTALL_CRONS: 500,
  parseInstallCronRef: (ref: string) => ref.startsWith("vercel-install:") ? { projectId: "p", path: "/api/run" } : null,
  installCronSnippet: () => ({ envName: "SPOOKY_CHECKIN_URL_ABC", snippet: "await fetch(process.env.SPOOKY_CHECKIN_URL_ABC!)" }),
  watchInstalledCrons: vi.fn(),
}));

import VercelInstalled from "./page";
import { retryInstall } from "./retry-install";

const connection = "11111111-1111-1111-1111-111111111111";

describe("Vercel install result", () => {
  beforeEach(() => {
    m.where = [];
    let reads = 0;
    vi.mocked(getDb).mockReturnValue({
      select: () => ({ from: () => ({ where: (clause: unknown) => {
        m.where.push(clause);
        return reads++ === 0
          ? { limit: async () => [{ id: connection, externalAccountId: "integration:cfg" }] }
          : [{ name: "site /api/run", token: "private", externalRef: "vercel-install:p:/api/run" }];
      } }) }),
    } as never);
  });

  it("filters check-ins by the requested connection", async () => {
    const html = renderToStaticMarkup(await VercelInstalled({ searchParams: Promise.resolve({ connection }) }));
    expect(html).toContain("1 crons now watched");
    const query = new PgDialect().sqlToQuery(m.where[1] as never);
    expect(query.sql).toContain("vercel_connection_id");
    expect(query.params).toContain(connection);
    expect(query.sql).toContain('"status" not in');
    expect(query.params).toContain("paused");
    expect(query.params).toContain("retired");
  });

  it("explains partial reads, offers retry, and reports the cap", async () => {
    const html = renderToStaticMarkup(await VercelInstalled({ searchParams: Promise.resolve({ connection, incomplete: "1", capped: "1" }) }));
    expect(html).toContain("Some projects could not be read");
    expect(html).toContain("Retry project read");
    expect(html).toContain("500 cron safety bound");
  });

  it("uses the shared connection resync for a retry", async () => {
    m.resyncConnection.mockResolvedValue({ incomplete: false, capped: false });
    const form = new FormData();
    form.set("connection", connection);
    await expect(retryInstall(form)).rejects.toThrow(`redirect:/app/settings/vercel-installed?connection=${connection}`);
    expect(m.resyncConnection).toHaveBeenCalledWith("u1", connection, "user:u1", true);
  });
});
