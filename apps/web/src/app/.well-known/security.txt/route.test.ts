import { describe, expect, it } from "vitest";
import { GET } from "./route";

describe("GET /.well-known/security.txt", () => {
  it("answers 200 text/plain with the four RFC 9116 fields and an Expires within the next 366 days", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const lines = (await res.text()).trim().split("\n");
    expect(lines[0]).toBe("Contact: mailto:hello@spookyparticles.com");
    expect(lines[1]).toMatch(/^Expires: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(lines.slice(2)).toEqual(["Preferred-Languages: en", "Canonical: https://spookyparticles.com/.well-known/security.txt"]);
    const expires = Date.parse(lines[1].slice("Expires: ".length));
    expect(expires).toBeGreaterThan(Date.now());
    expect(expires - Date.now()).toBeLessThanOrEqual(366 * 86_400_000);
  });
});
