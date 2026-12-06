import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const app = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const sessionView = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const tokenCore = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionContextPanel.tsx",
    import.meta.url,
  ),
  "utf8",
);
const inspection = readFileSync(new URL("../src/renderer/src/contextInspection.ts", import.meta.url), "utf8");
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("session context panel", () => {
  it("keeps Session context in the project details popover", () => {
    const menuStart = sessionView.indexOf(
      'className="session-project-actions"',
    );
    const menuEnd = sessionView.indexOf("</div>", menuStart);
    const menu = sessionView.slice(menuStart, menuEnd);

    expect(menuStart).toBeGreaterThanOrEqual(0);
    expect(menuEnd).toBeGreaterThan(menuStart);
    expect(menu).toContain("Session context");
    expect(menu).toContain("onOpenSessionContext()");
    expect(menu.indexOf("Session context")).toBeLessThan(
      menu.indexOf("Show in file manager"),
    );
  });

  it("keeps floating and docked presentation state in App", () => {
    const inlineState =
      /useState<(?=[^>]*"closed")(?=[^>]*"floating")(?=[^>]*"docked")[^>]+>\(\s*"closed"\s*\)/.test(
        app,
      );
    const namedMode = app.match(
      /type\s+([A-Za-z_$][\w$]*)\s*=\s*"closed"\s*\|\s*"floating"\s*\|\s*"docked"/,
    );
    const namedState =
      namedMode !== null &&
      new RegExp(
        `useState<${namedMode[1]}>\\(\\s*"closed"\\s*\\)`,
      ).test(app);

    expect(inlineState || namedState).toBe(true);

    const workRow = app.indexOf("work-row");
    const chatPanel = app.indexOf('className="panel"', workRow);
    const contextDock = app.indexOf("session-context-dock", workRow);
    const sideStack = app.indexOf("side-stack", workRow);

    expect(workRow).toBeGreaterThanOrEqual(0);
    expect(chatPanel).toBeGreaterThan(workRow);
    expect(contextDock).toBeGreaterThan(chatPanel);
    expect(sideStack).toBeGreaterThan(contextDock);
    expect(app).toContain("<TokenCorePanel");
    expect(app.slice(contextDock, sideStack)).toContain("sessionContextPanel");
  });

  it("names the surface Session context and exposes modal and dock semantics", () => {
    expect(tokenCore).toMatch(/<h2[^>]*>\s*Session context\s*<\/h2>/);
    expect(tokenCore).toMatch(/Pin Session context to the right side/i);
    expect(tokenCore).toMatch(/Show Session context as a floating panel/i);
    expect(tokenCore).toContain("aria-pressed={pinned}");

    expect(tokenCore).toMatch(/(?:role="dialog"|role:\s*"dialog")/);
    expect(tokenCore).toMatch(
      /(?:aria-modal="true"|"aria-modal":\s*true)/,
    );
    expect(tokenCore).toContain("<aside");
    expect(tokenCore).toContain("aria-labelledby=");
    expect(tokenCore).toContain("createPortal(");
    // Daemon-default sessions name the model the runtime ran and show this turn's live usage.
    expect(tokenCore).toContain("daemon default");
    expect(tokenCore).toContain("this turn so far:");
    expect(app).toContain("resolveContextIdentity(activeModelName, activeProviderName, activeUsage)");
  });

  it("bounds the dock width and gives its contents compact layout rules", () => {
    const dock = declarations(".session-context-dock");
    const hasClamp = /width:\s*clamp\(/.test(dock);
    const hasMinAndMax =
      /min-width:\s*[^;]+;/.test(dock) &&
      /max-width:\s*[^;]+;/.test(dock);

    expect(hasClamp || hasMinAndMax).toBe(true);
    expect(styles).toMatch(
      /\.session-context-dock\s+\.tcore-metrics\s*\{[^}]*grid-template-columns:\s*1fr;/,
    );

    const compactSelectors = new Set(
      styles.match(/\.session-context-dock\s+\.tcore-[\w-]+/g) ?? [],
    );
    expect(compactSelectors.size).toBeGreaterThanOrEqual(2);
  });

  it("uses the app's neutral inspector palette instead of saturated status colors", () => {
    expect(tokenCore).not.toMatch(
      /#(?:4b9cff|ff6844|55c879|e9b72e|2fa85e|666b75)/i,
    );
    for (let index = 1; index <= 5; index += 1) {
      expect(inspection).toContain(`var(--tcore-source-${index})`);
      expect(styles).toContain(`--tcore-source-${index}:`);
    }

    const pin = declarations(".tcore-pin.on");
    expect(pin).toContain("color: var(--text)");
    expect(pin).toContain("background: var(--hover)");
    expect(pin).not.toContain("var(--brand)");
    expect(pin).not.toContain("var(--brand-soft)");

    expect(declarations(".tcore")).toContain("outline: none");

    const context = declarations(".tcore-context");
    expect(context).toContain("background: var(--bg)");
    expect(context).toContain("border: 1px solid var(--border)");

    for (const selector of [".tcore-metrics", ".tcore-foot"]) {
      const section = declarations(selector);
      expect(section).toContain("background: transparent");
      expect(section).toContain("border-top: 1px solid var(--border)");
    }
  });
});
