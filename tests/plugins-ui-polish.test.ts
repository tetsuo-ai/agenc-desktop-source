import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const pane = readFileSync(
  new URL("../src/renderer/src/components/plugins/PluginsPane.tsx", import.meta.url),
  "utf8",
);
const editor = readFileSync(
  new URL("../src/renderer/src/components/plugins/PluginMcpEditor.tsx", import.meta.url),
  "utf8",
);
const tabs = readFileSync(
  new URL("../src/renderer/src/components/plugins/PluginTabs.tsx", import.meta.url),
  "utf8",
);
const surface = readFileSync(
  new URL(
    "../src/renderer/src/components/plugins/PluginsSurface.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const pluginStyles = styles.slice(
  styles.indexOf("/* ============ Unified Plugins workspace ============ */"),
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = pluginStyles.match(
    new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`),
  );
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

type Declaration = {
  readonly property: string;
  readonly value: string;
};

function declarationBlocksFor(
  selector: string,
  includePseudoStates = false,
): readonly string[] {
  const matches: string[] = [];
  for (const [, selectorList = "", block = ""] of pluginStyles.matchAll(
    /([^{}]+)\{([^{}]*)\}/g,
  )) {
    const selectors = selectorList
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (
      selectors.some((entry) =>
        includePseudoStates ? entry.includes(selector) : entry === selector,
      )
    ) {
      matches.push(block);
    }
  }
  expect(matches.length, "missing " + selector + " rule").toBeGreaterThan(0);
  return matches;
}

function declarationEntriesFor(
  selector: string,
  includePseudoStates = false,
): readonly Declaration[] {
  return declarationBlocksFor(selector, includePseudoStates).flatMap((block) =>
    block
      .split(";")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const separator = entry.indexOf(":");
        return {
          property: entry.slice(0, separator).trim(),
          value: entry.slice(separator + 1).trim(),
        };
      })
      .filter((entry) => entry.property.length > 0),
  );
}

function pixelValue(selector: string, property: string): number {
  const value = [...declarationEntriesFor(selector)]
    .reverse()
    .find((entry) => entry.property === property)?.value;
  const pixels = value?.match(/^(\d+(?:\.\d+)?)px$/)?.[1];
  expect(
    pixels,
    selector + " needs " + property + " in pixels",
  ).toBeDefined();
  return Number(pixels);
}

function visibleBorderDeclarations(selector: string): readonly Declaration[] {
  return declarationEntriesFor(selector, true).filter(({ property, value }) => {
    if (
      !/^border(?:-(?:top|right|bottom|left))?(?:-width)?$/.test(property)
    ) {
      return false;
    }
    const normalized = value.toLowerCase();
    return (
      !/^(?:0(?:px)?|none)$/.test(normalized) &&
      !normalized.includes("transparent")
    );
  });
}

describe("plugins workspace polish", () => {
  it("uses one measured sliding indicator for every tab family", () => {
    expect(tabs).toContain('className="plugin-tab-indicator"');
    expect(tabs).toContain('"--plugin-tab-x"');
    expect(tabs).toContain('"--plugin-tab-w"');
    expect(tabs).toContain("new ResizeObserver(measure)");
    expect(tabs).toContain('dataset.indicatorReady = "true"');
    expect(tabs).toContain('aria-orientation={mode === "tabs" ? "horizontal" : undefined}');
    expect(tabs).toContain('`${idPrefix}-panel-${option.value}`');
    expect(tabs).not.toContain('event.key === "ArrowDown"');
    expect(tabs).not.toContain('event.key === "ArrowUp"');

    expect(pane.match(/<PluginTabs/g)?.length).toBeGreaterThanOrEqual(4);
    expect(editor).toContain("<PluginTabs");
    expect(pane).toContain('ariaLabel="Plugin management"');
    expect(pane).toContain('role="tabpanel"');
    expect(editor).toContain('ariaLabel="MCP transport"');

    const indicator = declarations(".plugin-tab-indicator");
    expect(indicator).toContain("transform: translate3d(var(--plugin-tab-x, 0px), 0, 0)");
    expect(indicator).toMatch(/transition:[\s\S]*transform/);
    expect(indicator).toMatch(/transition:[\s\S]*width/);
  });

  it("removes the resting search outline while preserving keyboard focus", () => {
    const search = declarations(".plugin-search");
    expect(search).toContain("border: 0");
    expect(search).toContain("outline: 0");
    expect(search).not.toContain("border: 1px solid var(--plugin-border)");

    const focus = declarations(".plugin-search:has(input:focus-visible)");
    expect(focus).toContain("outline: 1px solid");
    expect(focus).toContain("var(--plugin-search-focus)");
    expect(focus).toContain("outline-offset: 0");
    expect(search).toContain("--plugin-search-focus: var(--plugin-muted)");
    expect(declarations("html:root .plugin-search > input:focus-visible")).toContain("outline: 0");
    expect(declarations("html:root .plugin-search > button:focus-visible")).toContain("outline: 2px solid var(--plugin-search-focus)");
  });

  it("keeps toolbar, search, tab, action, and switch controls compact", () => {
    const squareControls = [
      ".plugin-icon-button",
      ".plugin-manager-back",
    ] as const;
    for (const selector of squareControls) {
      const width = pixelValue(selector, "width");
      const height = pixelValue(selector, "height");
      expect(width, selector).toBeLessThanOrEqual(32);
      expect(height, selector).toBeLessThanOrEqual(32);
      expect(width, selector).toBe(height);
    }

    expect(pixelValue(".plugin-search", "height")).toBeLessThanOrEqual(40);
    expect(pixelValue(".plugin-search.compact", "height")).toBeLessThanOrEqual(
      34,
    );
    expect(
      pixelValue(".plugin-segmented > button", "min-height"),
    ).toBeLessThanOrEqual(30);
    expect(pixelValue(".plugin-add-button", "min-height")).toBeLessThanOrEqual(
      32,
    );
    expect(
      pixelValue(".plugin-install-button", "min-height"),
    ).toBeLessThanOrEqual(32);
    expect(pixelValue(".plugin-update-pill", "min-height")).toBeLessThanOrEqual(
      30,
    );
    expect(pixelValue(".plugin-switch", "width")).toBeLessThanOrEqual(40);
    expect(pixelValue(".plugin-switch", "height")).toBeLessThanOrEqual(24);
  });

  it("keeps resting action buttons free of decorative borders", () => {
    const actionButtons = [
      ".plugin-icon-button",
      ".plugin-add-button",
      ".plugin-primary-button",
      ".plugin-secondary-button",
      ".plugin-install-button",
      ".plugin-update-pill",
      ".plugin-auth-button",
      ".plugin-danger-button",
      ".plugin-back-button",
      ".plugin-manager-back",
      ".plugin-see-more",
    ] as const;

    for (const selector of actionButtons) {
      expect(visibleBorderDeclarations(selector), selector).toEqual([]);
    }
  });

  it("keeps the Add menu neutral and theme-aware", () => {
    const menu = declarationBlocksFor(".plugin-add-menu").join("\n");
    expect(menu).toContain("background: var(--plugin-surface-raised)");
    expect(menu).toContain("border: 1px solid var(--plugin-border)");

    const icon = declarations(".plugin-add-menu-icon");
    expect(icon).toContain("color: var(--plugin-ink)");
    expect(icon).toContain("background: var(--plugin-control)");

    for (const block of declarationBlocksFor(".plugin-add-menu-icon", true)) {
      expect(block).not.toContain("var(--plugin-brand)");
      expect(block).not.toMatch(/#(?:f0a93c|f59e0b)/i);
    }

    expect(
      declarationBlocksFor(
        ".plugin-add-menu > button:hover .plugin-add-menu-icon",
      ).join("\n"),
    ).toContain("background: var(--plugin-control-hover)");
  });

  it("keeps marketplace chrome neutral instead of using amber brand accents", () => {
    expect(pluginStyles).not.toMatch(
      /(?:--plugin-brand|#f0a93c|#9a5b00|#f59e0b)/i,
    );

    const activeCount = declarations(
      ".plugin-manager-tabs button.active span",
    );
    expect(activeCount).toContain("color: inherit");

    const update = declarations(".plugin-update-pill");
    expect(update).toContain("color: var(--plugin-ink)");
    expect(update).toContain("background: var(--plugin-control)");
    expect(declarations(".plugin-update-pill:hover:not(:disabled)")).toContain(
      "background: var(--plugin-control-hover)",
    );

    const fieldFocus = declarationBlocksFor(".plugin-field input:focus").join(
      "\n",
    );
    expect(fieldFocus).toContain("outline: 2px solid var(--plugin-focus)");
  });

  it("keeps the MCP editor compact with distinct cards and field surfaces", () => {
    expect(editor).toContain(
      'className="plugin-editor-card plugin-editor-basics"',
    );
    expect(editor).toContain('className="plugin-editor-card plugin-editor-connection"');
    expect(editor).toContain('role="tabpanel" aria-labelledby="plugin-manager-tab-mcps"');

    const editorShell = declarations(".plugin-mcp-editor");
    expect(editorShell).toContain("width: min(100%, 820px)");
    expect(editorShell).toContain("container-name: plugin-mcp-editor");
    expect(editorShell).toContain("container-type: inline-size");

    const card = declarations(".plugin-editor-card");
    expect(card).toContain("background: var(--plugin-row)");
    expect(card).toContain("border: 1px solid var(--plugin-border)");
    expect(card).toContain("padding: 16px");

    const fields = declarationBlocksFor(
      ".plugin-mcp-editor .plugin-field input",
    ).join("\n");
    expect(fields).toContain("background: var(--plugin-field)");
    expect(fields).toContain("border: 1px solid var(--plugin-field-border)");
    expect(fields).not.toContain("background: var(--plugin-row)");

    expect(pluginStyles).not.toContain(".plugin-editor-card:focus-within");
    expect(pluginStyles).not.toMatch(
      /\.plugin-workspace-scroll\s+\.plugin-editor-card\s*\{/,
    );
    expect(declarations(".plugin-mcp-editor button:focus-visible")).toContain(
      "outline: 2px solid var(--plugin-focus)",
    );

    const lightWorkspace = declarations(
      ".plugin-workspace-scroll .plugins-pane",
    );
    expect(lightWorkspace).toContain("--plugin-row: #ffffff");
    expect(lightWorkspace).toContain("--plugin-field: #f5f5f6");
    expect(lightWorkspace).toContain("--plugin-field-muted: #6c7079");

    const darkWorkspace = declarationBlocksFor(
      "html.theme-dark .plugin-workspace-scroll .plugins-pane",
    ).join("\n");
    expect(darkWorkspace).toContain("--plugin-row: #1d1f24");
    expect(darkWorkspace).toContain("--plugin-field: #25272d");
    expect(darkWorkspace).toContain("--plugin-field-muted: #a4a7af");

    expect(pluginStyles).toContain(
      "@container plugin-mcp-editor (max-width: 620px)",
    );
  });

  it("uses reachable light and dark surfaces for plugin detail dialogs", () => {
    expect(pluginStyles).not.toContain('data-theme="light"');
    expect(pluginStyles).not.toContain("html.theme-light");

    const modal = declarations(".plugin-modal-backdrop");
    expect(modal).toContain("--plugin-dialog-surface: #ffffff");
    expect(modal).toContain("--plugin-primary-bg: #17181c");

    const darkModal = declarations("html.theme-dark .plugin-modal-backdrop");
    expect(darkModal).toContain("--plugin-dialog-surface: #202126");
    expect(darkModal).toContain("--plugin-primary-bg: #ffffff");

    expect(declarations(".plugin-skill-dialog")).toContain(
      "background: var(--plugin-dialog-surface)",
    );
    expect(declarations(".plugin-detail-hero")).toContain("#ecebf4 100%");
    expect(declarations("html.theme-dark .plugin-detail-hero")).toContain(
      "#100e17 100%",
    );
    expect(declarations(".plugin-detail-prompt")).toContain(
      "background: rgba(255, 255, 255, 0.82)",
    );
    expect(declarations("html.theme-dark .plugin-detail-prompt")).toContain(
      "background: rgba(16, 14, 24, 0.72)",
    );
  });

  it("uses restrained ink and label weights in light mode", () => {
    const paneDeclarations = declarations(".plugins-pane");
    expect(paneDeclarations).toContain("--plugin-ink: #2b2d33");
    expect(paneDeclarations).toContain("color: var(--plugin-ink)");

    const darkDeclarations = declarations("html.theme-dark .plugins-pane");
    expect(darkDeclarations).toContain("--plugin-ink: var(--text)");

    const inkSelectors = [
      ".plugin-segmented > button.active",
      ".plugin-install-button",
      ".plugin-add-menu",
      ".plugin-add-menu-icon",
      ".plugin-search input",
      ".plugin-row-name",
    ] as const;

    for (const selector of inkSelectors) {
      expect(
        declarationBlocksFor(selector).join("\n"),
        selector,
      ).toContain("color: var(--plugin-ink)");
    }

    const lightWeights = [
      [
        "html:not(.theme-dark) .plugins-pane .plugin-browse-intro h1",
        560,
      ],
      [
        "html:not(.theme-dark) .plugins-pane .plugin-section-title h2",
        540,
      ],
      [
        "html:not(.theme-dark) .plugins-pane .plugin-segmented > button.active",
        530,
      ],
      ["html:not(.theme-dark) .plugins-pane .plugin-row-name", 530],
      ["html:not(.theme-dark) .plugins-pane .plugin-install-button", 520],
    ] as const;

    for (const [selector, expectedWeight] of lightWeights) {
      const block =
        selector ===
        "html:not(.theme-dark) .plugins-pane .plugin-browse-intro h1"
          ? declarations(selector)
          : declarationBlocksFor(selector).join("\n");
      expect(block, selector).toContain(`font-weight: ${expectedWeight}`);
    }
  });

  it("uses neutral theme-aware contrast and physical motion for plugin switches", () => {
    expect(pane).toContain('role="switch"');
    expect(pane).toContain("aria-checked={checked}");

    const track = declarations(".plugin-switch");
    expect(track).toMatch(/transition:[\s\S]*background-color/);

    const enabled = declarations(".plugin-switch.on");
    expect(enabled).toContain("background: var(--plugin-primary-bg)");
    expect(enabled).not.toContain("#2196f3");

    const knob = declarations(".plugin-switch > span");
    expect(knob).toMatch(/transition:[\s\S]*transform/);
    const enabledKnob = declarations(".plugin-switch.on > span");
    expect(enabledKnob).toContain("background: var(--plugin-primary-fg)");
    expect(enabledKnob).toMatch(/transform:\s*translateX\(\d+(?:\.\d+)?px\)/);
  });

  it("gives plugin rows and tab content restrained interaction feedback", () => {
    expect(declarations(".plugin-capability-row")).toMatch(
      /transition:[\s\S]*transform/,
    );
    expect(declarations(".plugin-capability-row:hover")).toContain(
      "transform: translateY(-1px)",
    );
    expect(declarations(".plugin-tab-panel")).toMatch(
      /animation:\s*plugin-panel-in/,
    );
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain(".plugin-tab-indicator,");
  });

  it("mounts the real catalog in a solid, independently scrolling main workspace", () => {
    expect(surface).toContain("<PluginsPane");
    // The Plugins page is the one place that reads AgenC's catalog.
    expect(surface).toContain("window.agenc.pluginStatus({ catalog: true })");
    expect(surface).toContain("window.agenc.reloadDaemon()");

    const workspace = declarations(".plugin-workspace-scroll");
    expect(workspace).toContain("overflow-y: auto");
    expect(workspace).toContain("overscroll-behavior: contain");
    expect(workspace).toContain("background: #f3f3f3");

    expect(pluginStyles).toMatch(
      /html\.theme-dark \.plugin-workspace-panel,[\s\S]*?background:\s*#15161b/,
    );
    expect(pluginStyles).toMatch(
      /html\.theme-dark \.plugin-workspace-scroll \.plugins-pane,[\s\S]*?--plugin-selected:\s*#2b2e37/,
    );
  });
});
