/** #85 Feed checks on the settings screen: shown read-only, saved back unchanged. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import * as lib from "./job-settings-lib";
import { JobSettingsFields } from "./job-settings";

const feedJob: lib.StoredJobSettings = {
  owner: "news agent",
  maxRunMinutes: null,
  minCount: null,
  failRateThreshold: 10,
  failRateMinAttempts: 5,
  schedule: "0 * * * *",
  timeZone: "UTC",
  probe: { url: "https://example.com/feed.xml", feed: { newestWithinHours: 24, minItems: 5 } } as lib.Probe,
};

describe("feed checks on the settings screen", () => {
  it("describes a feed check in words", () => {
    expect(lib.describeFeedCheck({ newestWithinHours: 24 })).toBe("newest item within 24 hours");
    expect(lib.describeFeedCheck({ newestWithinHours: 24, minItems: 5 })).toBe("newest item within 24 hours, at least 5 items");
  });
  it("shows the feed check read-only on the edit form, with no URL or rule inputs", () => {
    const fixedProbe = lib.fixedProbeText(feedJob.probe);
    expect(fixedProbe).toBe("https://example.com/feed.xml: newest item within 24 hours, at least 5 items");
    const html = renderToStaticMarkup(createElement(JobSettingsFields, { value: lib.settingsFromJob(feedJob), onChange: () => undefined, manual: true, idPrefix: "edit-f", fixedProbe }));
    expect(html).toContain("newest item within 24 hours, at least 5 items");
    expect(html).toContain("https://example.com/feed.xml");
    expect(html).not.toContain('type="url"');
    expect(html).not.toContain("Add rule");
  });
  it("saving another field keeps the feed probe byte-identical", () => {
    const before = JSON.stringify(feedJob.probe);
    const value = lib.settingsFromJob(feedJob);
    value.owner = "new owner";
    value.probeUrl = "https://example.com/other";
    expect(lib.buildSettingsPatch(feedJob, value, true)).toEqual({ owner: "new owner" });
    expect(JSON.stringify(feedJob.probe)).toBe(before);
  });
});

describe("page checks on the settings screen", () => {
  const pageJob: lib.StoredJobSettings = { ...feedJob, probe: { url: "https://example.com/", page: {} } as lib.Probe };

  it("shows a URL-only page check read-only, so an edit cannot be silently dropped", () => {
    const fixedProbe = lib.fixedProbeText(pageJob.probe);
    expect(fixedProbe).toBe("https://example.com/: Page loads");
    const html = renderToStaticMarkup(createElement(JobSettingsFields, { value: lib.settingsFromJob(pageJob), onChange: () => undefined, manual: true, idPrefix: "edit-p", fixedProbe }));
    expect(html).toContain("Page loads");
    expect(html).not.toContain('type="url"');
    expect(html).not.toContain("Add rule");
  });

  it("describes a page check with link rules", () => {
    const probe = { url: "https://example.com/", page: { links: [{ text: "Subscribe", hrefStartsWith: "https://x.substack.com" }] } } as lib.Probe;
    expect(lib.fixedProbeText(probe)).toBe('https://example.com/: "Subscribe" goes to https://x.substack.com');
  });

  it("has no fixed text for a JSON check, which the form edits", () => {
    expect(lib.fixedProbeText({ url: "https://example.com/api", expect: [] } as unknown as lib.Probe)).toBeNull();
    expect(lib.fixedProbeText(null)).toBeNull();
  });
});
