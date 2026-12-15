import { describe, expect, it } from "vitest";
import { sourceHost } from "./ref";

const long = `${"a".repeat(30)}.${"b".repeat(30)}.${"c".repeat(30)}.${"d".repeat(25)}.com`;

describe("sourceHost", () => {
  it.each([
    ["port", "https://example.com:8443/x?y=1", "example.com"],
    ["our subdomain", "https://docs.spookyparticles.com/a", "self"],
    ["our other domain", "spookyparticles.ai", "self"],
    ["lookalike", "https://evilspookyparticles.com/", "evilspookyparticles.com"],
    ["IPv4", "http://203.0.113.9/path", "ip"],
    ["IPv4 hex", "http://0x7f.1/", "ip"],
    ["IPv4 decimal", "http://2130706433/", "ip"],
    ["IPv6", "http://[2001:db8::1]:8080/", "ip"],
    ["localhost", "http://localhost:3000/", "other"],
    ["120 char host", `https://${long}/`, "other"],
    ["mailto", "mailto:a@b.co", "direct"],
    ["malformed", "http://", "direct"],
    ["empty", "", "direct"],
    ["uppercase", "https://News.EXAMPLE.Com/Path", "news.example.com"],
  ])("%s", (_name, input, expected) => {
    expect(long.length).toBeGreaterThan(100);
    expect(sourceHost(input)).toBe(expected);
  });
  it("direct for non-strings", () => expect(sourceHost(null)).toBe("direct"));
});
