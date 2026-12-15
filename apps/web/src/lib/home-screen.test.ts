import { describe, expect, it } from "vitest";
import { homeScreen, signInMethod } from "./home-screen";

const base = { connections: 0, jobs: 0, keys: 0, canInstall: true };

describe("signInMethod", () => {
  it("reads the provider ids", () => {
    expect(signInMethod(["vercel"])).toBe("vercel");
    expect(signInMethod(["github"])).toBe("github");
    expect(signInMethod(["google"])).toBe("google");
    expect(signInMethod([])).toBe("other");
    expect(signInMethod(["credential"])).toBe("other");
  });
  it("Vercel wins when there are several, in any order", () => {
    expect(signInMethod(["github", "vercel"])).toBe("vercel");
    expect(signInMethod(["google", "github", "vercel"])).toBe("vercel");
    expect(signInMethod(["google", "github"])).toBe("github");
  });
});

describe("homeScreen", () => {
  it("a Vercel-only person with nothing gets the connect-first screen", () => {
    expect(homeScreen({ ...base, providerIds: ["vercel"] })).toBe("connect-vercel");
  });
  it("a person with Vercel and GitHub linked gets it too", () => {
    expect(homeScreen({ ...base, providerIds: ["github", "vercel"] })).toBe("connect-vercel");
  });
  it("GitHub-only and Google-only get today's screen", () => {
    expect(homeScreen({ ...base, providerIds: ["github"] })).toBe("home");
    expect(homeScreen({ ...base, providerIds: ["google"] })).toBe("home");
    expect(homeScreen({ ...base, providerIds: [] })).toBe("home");
  });
  it("a Vercel person who already has a connection or a job gets the normal home", () => {
    expect(homeScreen({ ...base, providerIds: ["vercel"], connections: 1 })).toBe("home");
    expect(homeScreen({ ...base, providerIds: ["vercel"], jobs: 1 })).toBe("home");
  });
  it("a Vercel person with a live API key and no job gets the normal home, with the agent banner", () => {
    expect(homeScreen({ ...base, providerIds: ["vercel"], keys: 1 })).toBe("home");
  });
  it("without the Vercel install set up there is nothing to connect, so the normal home", () => {
    expect(homeScreen({ ...base, providerIds: ["vercel"], canInstall: false })).toBe("home");
  });
});
