import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChannelHint } from "./channels";
import { CloudflareConnect } from "./cloudflare-connect";
import { NetlifyConnect } from "./netlify-connect";
import { PROMISES } from "./promises";
import { providerStatus, SettingsView } from "./settings-view";

let params = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => params, useRouter: () => ({}) }));
vi.mock("@/lib/auth-client", () => ({ authClient: {} }));
vi.mock("@/components/use-api", async (original) => ({
  ...await original<typeof import("@/components/use-api")>(),
  useApi: (path: string) => ({
    data: {
      "/api/v1/me": { signInIdentities: [{ provider: "github", accountId: "1", since: "2026-12-01T00:00:00Z" }] },
      "/api/v1/connections": { connections: params.has("connected") ? [
        { provider: "github", id: "1", display: "one", status: "active" },
        { provider: "github", id: "2", display: "two", status: "active" },
        { provider: "github", id: "3", display: "old", status: "revoked" },
        { provider: "vercel", id: "4", display: "team", status: "active" },
      ] : [] },
      "/api/v1/mutes": { mutes: [] },
      "/api/v1/notices/clear": { cleared: [] },
      "/api/v1/public-feed": { on: false },
      "/api/v1/me/marketing": { optedIn: false },
      "/api/v1/alert-settings": { notify_level: "needs_me", account_email: true, digest: false },
    }[path],
  }),
}));

function settings(query = "", integrationEnabled = true) {
  params = new URLSearchParams(query);
  return renderToStaticMarkup(createElement(SettingsView, { integrationEnabled, vercelSignInEnabled: false }));
}

const sources = readdirSync(import.meta.dirname, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
  .map((file) => ({ file, text: readFileSync(join(import.meta.dirname, file), "utf8").replace(/\s+/g, " ") }));

describe("Settings promises", () => {
  it("keeps the approved wording", () => {
    expect(PROMISES).toEqual({
      accounts: "Read only toward your accounts; nothing is ever deleted on them.",
      githubScope: "Metadata and deployments, read.",
      gmailScope: "One scope, gmail.readonly.",
      vercelScope: "Vercel sets what this can read, and you pick the projects.",
      vercelRead: "Vercel cannot make a token read-only, so read-only is enforced in our code.",
      vercelRole: "Vercel tokens cannot be made read-only; they carry your role.",
      vercelGet: "So read-only is enforced on our side: the code that holds this token sends GET requests plus one read-only query of request history to see whether schedules ran, and it keeps projects, deployments and domains.",
      vercelSchedule: "Read-only in code: GET plus one schedule-history query.",
      vercelValues: "Vercel includes environment variable values in its project response; they are dropped in memory and never stored or logged.",
      vercelToken: "The token is encrypted at rest. To revoke, delete it at Vercel; revoking here wipes our copy.",
      cloudflareLead: "Spooky only reads.",
      cloudflareEdit: "A token with any Edit permission is refused when Cloudflare shows it, and the code that holds this token sends GET requests only.",
      cloudflareRefuse: "A read-only token; Spooky refuses one that can edit.",
      cloudflareToken: "The token is encrypted at rest. To revoke, delete it at Cloudflare; revoking here wipes our copy.",
      signIn: "Each signs you in to this account.",
      digest: "One email each morning. Off unless you turn it on.",
      download: "Tokens and secret values are never in it.",
      empty: "Access is read-only, and you can revoke it here.",
      stopped: "Nothing is deleted, and you can turn it back on here.",
      connected: "Read-only.",
      channels: "Stored encrypted, shown masked, removable here.",
      ntfy: "Anyone who knows this topic can read your alerts on ntfy.sh, so use a long random one and keep it private.",
      google: "A connected inbox adds its Google account here.",
      feed: "Anonymous. Each row is only a time, the kind of break and how long the fix took, like Nov 14 · 10:09 · Deploy failed · 10 min. Never a project, repo, name or error. Turn it off any time.",
      marketing: "Occasional emails about new features. Off unless you turn it on. Unsubscribe any time.",
    });
  });

  it.each(Object.entries(PROMISES))("%s has one definition, one use and one rendered copy", (key, sentence) => {
    const definitions = sources.flatMap(({ file, text }) => text.split(sentence).slice(1).map(() => file));
    expect(definitions).toEqual(["promises.ts"]);
    const uses = sources.filter(({ file }) => file !== "promises.ts")
      .flatMap(({ text }) => text.match(new RegExp(`\\bPROMISES\\.${key}\\b`, "g")) ?? []);
    expect(uses).toHaveLength(1);

    const html = key === "channels" || key === "ntfy"
      ? renderToStaticMarkup(createElement(ChannelHint, { kind: "ntfy" }))
      : settings(key === "connected" ? "connected=github" : "");
    expect(html.split(sentence)).toHaveLength(2);
  });
});

describe("Settings", () => {
  it("links to Netlify's personal access token deletion controls", () => {
    const html = renderToStaticMarkup(createElement(NetlifyConnect, { open: true, onConnected: () => {}, onClose: () => {} }));
    expect(html).toContain('<a href="https://app.netlify.com/user/applications#personal-access-tokens"');
    expect(html).toMatch(/<a [^>]+>Delete your personal access token in Netlify<\/a>/);
  });

  it.each([true, false])("folds both token guides by default (integration %s)", (enabled) => {
    const html = settings("", enabled);
    expect(html).toContain(enabled ? "Add a read token" : "Add a Vercel token");
    expect(html).not.toContain("vercel.com/account/tokens");
    expect(html).not.toContain("pre-filled Cloudflare token page");
    expect(settings("vercel=open", enabled)).toContain("vercel.com/account/tokens");
  });

  it("counts linked accounts without revoked rows", () => {
    const html = settings("connected=github");
    expect(html).toContain("GitHub connected. Read-only.");
    const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("GitHub · 2 accounts");
    expect(text).toContain("Vercel · connected");
    expect(text).toContain("Gmail · not connected");
  });

  it("shows one promise line per provider and folds the rest behind What Spooky reads", () => {
    const html = settings("", false);
    const [open, ...folded] = html.split("<details");
    for (const line of [PROMISES.githubScope, PROMISES.vercelRead, PROMISES.cloudflareLead, PROMISES.gmailScope]) {
      expect(html.split(line)).toHaveLength(2);
    }
    expect(folded).toHaveLength(3);
    expect(html.match(/What Spooky reads/g)).toHaveLength(3);
    for (const line of [PROMISES.vercelRole, PROMISES.vercelGet, PROMISES.vercelSchedule, PROMISES.vercelValues, PROMISES.vercelToken, PROMISES.cloudflareEdit, PROMISES.cloudflareRefuse, PROMISES.cloudflareToken, PROMISES.empty]) {
      expect(open).not.toContain(line);
      expect(html.split(line)).toHaveLength(2);
    }
    expect(html).not.toMatch(/<details[^>]*open=""/);
  });

  it("leads Vercel with its scope line when the install is on, and folds the token sentence", () => {
    const html = settings("", true);
    const section = html.slice(html.indexOf('id="vercel"'), html.indexOf('id="cloudflare"'));
    const [visible, folded] = section.split("<details");
    expect(visible).toContain(PROMISES.vercelScope);
    expect(visible).not.toContain(PROMISES.vercelRead);
    expect(folded).toContain(PROMISES.vercelRead);
    for (const line of [PROMISES.vercelScope, PROMISES.vercelRead]) expect(html.split(line)).toHaveLength(2);
  });

  it("opens the notices with the token form so they read before a paste", () => {
    const html = settings("vercel=open", true);
    const vercelSection = html.slice(html.indexOf('id="vercel"'), html.indexOf('id="cloudflare"'));
    expect(vercelSection).toMatch(/<details[^>]*open=""/);
    for (const line of [PROMISES.vercelRole, PROMISES.vercelGet, PROMISES.vercelToken]) expect(vercelSection.split(line)).toHaveLength(2);
    expect(html.match(/<details[^>]*open=""/g)).toHaveLength(1);
  });

  it("lists Gmail right after Cloudflare, with its one promise line and nothing to fold", () => {
    const html = settings("");
    const order = ["github", "vercel", "cloudflare", "gmail"].map((id) => html.indexOf(`id="${id}"`));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    const gmail = html.slice(order[3], html.indexOf('id="data-title"'));
    expect(gmail).toContain(PROMISES.gmailScope);
    expect(gmail).toContain("Add Gmail inbox");
    expect(gmail).not.toContain("<details");
  });

  it("shows a paused or stopped sync as the section status word", () => {
    expect(providerStatus("github", [{ status: "active", sync: { paused: true, finishedAt: "x" } }] as never)).toBe("paused");
    expect(providerStatus("vercel", [{ status: "active", sync: { error: "x", finishedAt: "x" } }] as never)).toBe("stopped");
  });
});
