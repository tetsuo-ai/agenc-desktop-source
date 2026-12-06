import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { PluginsPane } from "./PluginsPane.js";
import type { PluginUiActions, PluginUiSnapshot } from "./pluginUiTypes.js";

const actions = {} as PluginUiActions;

function renderWarnings(problems: readonly string[], homeDir = "/Users/u"): string {
  const snapshot: PluginUiSnapshot = {
    plugins: [], skills: [], apps: [], mcps: [], marketplaces: [], skillProblems: problems,
  };
  return renderToStaticMarkup(createElement(PluginsPane, {
    initialSnapshot: snapshot,
    initialManagerTab: "skills",
    actions,
    homeDir,
  }));
}

describe("skill warnings", () => {
  it("shows hidden characters and shortens the main process home path", () => {
    const markup = renderWarnings(["/Users/u/.agents/skills/demo: bad\u202e\u200b\nname"]);
    expect(markup).toContain("<code>~/.agents/skills/demo</code>");
    expect(markup).toContain("bad&lt;U+202E&gt;&lt;U+200B&gt;&lt;U+000A&gt;name");
    expect(markup).not.toContain("/Users/u/.agents/skills/demo");
    expect(renderWarnings(["/Users/user/.agents/skills/demo: bad"]))
      .toContain("<code>/Users/user/.agents/skills/demo</code>");
    expect(renderWarnings(["Invalid file at /Users/u/.agents/skills/demo/SKILL.md"]))
      .toContain("Invalid file at ~/.agents/skills/demo/SKILL.md");
  });

  it("bounds the displayed warning after hidden characters are spelled out", () => {
    const warning = `/Users/u/.agents/skills/demo: ${"\u200b".repeat(400)}`;
    expect(warning.length).toBeLessThanOrEqual(500);
    const item = /<li>(.*?)<\/li>/su.exec(renderWarnings([warning]))?.[1];
    expect(item).toBeDefined();
    const displayed = item!.replace(/<[^>]*>/gu, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">");
    expect(displayed).toContain("<U+200B>");
    expect(displayed.length).toBeLessThanOrEqual(500);
  });

  it("counts the omitted warnings without counting the summary row", () => {
    const problems = [
      ...Array.from({ length: 100 }, (_, index) => `/skills/s${index}: invalid`),
      "150 more warnings not shown",
    ];
    const markup = renderWarnings(problems);
    expect(markup).toContain("250 skill warnings");
    expect(markup).not.toContain("101 skill warnings");
  });
});

describe("the first catalog read", () => {
  // AgenC's catalog is read only on this page (product decision, 2026-11-22), so the
  // first open of a home waits for Core to fetch it. The list says so in the
  // app's ticker words, never "No plugins match" for a catalog not read yet.
  const empty: PluginUiSnapshot = { plugins: [], skills: [], apps: [], mcps: [], marketplaces: [] };

  it("says the plugins are on their way while the page's read is in flight", () => {
    const browse = renderToStaticMarkup(createElement(PluginsPane, { initialSnapshot: empty, actions }));
    expect(browse).toContain("getting agenc&#x27;s plugins");
    expect(browse).not.toContain("No plugins match these filters.");
    const manage = renderToStaticMarkup(createElement(PluginsPane, { initialSnapshot: empty, initialManagerTab: "plugins", actions }));
    expect(manage).toContain("getting agenc&#x27;s plugins");
    expect(manage).not.toContain("No plugins match this search.");
  });

  it("offers no way to add another marketplace, nor to remove AgenC's", () => {
    const marketplaces = renderToStaticMarkup(createElement(PluginsPane, {
      initialSnapshot: { ...empty, marketplaces: [
        { name: "agenc-plugins", source: "https://agenc.tech/plugins/marketplace.json", pluginCount: 11, builtIn: true },
        { name: "added-before", source: "https://example.test/market.git", pluginCount: 0 },
      ] },
      initialManagerTab: "marketplace", actions,
    }));
    expect(marketplaces).toContain("AgenC offers plugins from its own catalog only.");
    expect(marketplaces).not.toMatch(/Add marketplace|GitHub, Git URL, or local folder/u);
    // One added before this release can still be removed.
    expect(marketplaces).not.toContain('aria-label="Remove agenc-plugins"');
    expect(marketplaces).toContain('aria-label="Remove added-before"');
  });
});
