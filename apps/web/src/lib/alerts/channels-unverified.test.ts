/**
 * #90 r2 security: the account-email fallback never mails an address the provider did not verify.
 * #90 r3: existing accounts keep it. email_verified is NOT NULL, so false is the only value that skips it,
 * and a verified user who signs in with Vercel (every Vercel-linked user on Dec 8) still gets the email.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema } from "@/db";
import { sendEmail } from "./email";
import { deliverToAll } from "./channels";
import { deliverToPerson } from "./person";

vi.mock("@/db", async (original) => ({ ...await original(), getDb: vi.fn() }));
vi.mock("./email", () => ({ sendEmail: vi.fn().mockResolvedValue({ ok: true }) }));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn(async () => undefined) }));

type Account = { providerId: string; accountId: string };

/** No channels, so the fallback runs. The user row (and its sign-in accounts) is whatever the test says. */
function withUser(user: { email: string; emailVerified: boolean }, accounts: Account[] = []) {
  const rows = (table: unknown) => table === schema.alertChannels ? [] : table === schema.account ? accounts : [user];
  const db = { select: () => ({ from: (table: unknown) => ({ where: () => Object.assign(rows(table), { limit: async () => rows(table) }) }) }) };
  vi.mocked(getDb).mockReturnValue(db as never);
}

beforeEach(() => vi.mocked(sendEmail).mockClear());

describe("alert email only to a verified address", () => {
  it("skips the fallback email when the address is unverified, and records why", async () => {
    withUser({ email: "admin@example.com", emailVerified: false });
    const result = await deliverToAll("user-1", { subject: "Down", text: "Down" });
    expect(result).toEqual([{ kind: "email", label: "account email", ok: false, reason: "email_unverified" }]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("deliverToPerson reports the same not-sent result", async () => {
    withUser({ email: "admin@example.com", emailVerified: false });
    const result = await deliverToPerson("user-1", { subject: "Down", text: "Down" }, { source: "test", project: null, class: "needs_you" });
    expect(result).toEqual([{ kind: "email", label: "account email", ok: false, reason: "email_unverified" }]);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("sends the fallback email when the address is verified", async () => {
    withUser({ email: "person@example.com", emailVerified: true });
    const result = await deliverToAll("user-1", { subject: "Down", text: "Down" });
    expect(result).toEqual([{ kind: "email", label: "account email", ok: true, reason: undefined }]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it("an existing verified account that signs in with Vercel still gets the fallback email", async () => {
    withUser({ email: "founder@example.com", emailVerified: true }, [{ providerId: "vercel", accountId: "v-1" }]);
    const result = await deliverToAll("user-1", { subject: "Down", text: "Down" });
    expect(result).toEqual([{ kind: "email", label: "account email", ok: true, reason: undefined }]);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendEmail).mock.calls[0][0]).toMatchObject({ to: "founder@example.com" });
  });

  it("the fallback is skipped only when emailVerified is false, whatever the sign-in provider", async () => {
    for (const providerId of ["vercel", "github", "google"]) {
      for (const emailVerified of [true, false]) {
        vi.mocked(sendEmail).mockClear();
        withUser({ email: "p@example.com", emailVerified }, [{ providerId, accountId: "x" }]);
        const [r] = await deliverToAll("user-1", { subject: "Down", text: "Down" });
        expect(r.ok).toBe(emailVerified);
        expect(r.reason).toBe(emailVerified ? undefined : "email_unverified");
        expect(sendEmail).toHaveBeenCalledTimes(emailVerified ? 1 : 0);
      }
    }
  });
});
