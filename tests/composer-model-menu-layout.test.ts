import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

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

describe("composer model menu layout", () => {
  it("keeps the model menu visible when Whisper is active", () => {
    expect(declarations(".composer-model-controls")).toMatch(/overflow:\s*visible;/);
    expect(styles).not.toContain(".composer-yield.away");
  });

  it("uses the theme-aware menu surface for every model popover", () => {
    for (const selector of [".mep-menu", ".mep-submenu", ".effort-card"]) {
      const block = declarations(selector);
      expect(block, selector).toMatch(/background:\s*var\(--menu-surface\);/);
      expect(block, selector).not.toContain("#1c1e23");
    }
  });
});
