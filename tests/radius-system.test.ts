import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

describe("shared corner geometry", () => {
  it("defines one semantic radius scale for the full app", () => {
    expect(styles).toMatch(/--radius-window:\s*16px/);
    expect(styles).toMatch(/--radius-surface:\s*12px/);
    expect(styles).toMatch(/--radius-control:\s*8px/);
    expect(styles).toMatch(/--radius-compact:\s*6px/);
    expect(styles).toMatch(/--radius-micro:\s*6px/);
    expect(styles).toMatch(/--radius-caret:\s*2px/);
    expect(styles).toMatch(/--radius-stroke:\s*1px/);
    expect(styles).toMatch(/--radius-pill:\s*999px/);
    expect(styles).toMatch(/--radius-round:\s*50%/);
    expect(styles).toMatch(/--radius-attached:\s*0/);
  });

  it("does not reintroduce arbitrary rectangular corner values", () => {
    const declarations = [
      ...styles.matchAll(
        /border(?:-(?:top|bottom)-(?:left|right))?-radius:\s*([^;]+);/g,
      ),
    ].map((match) => match[1]?.trim() ?? "");
    const rawNumeric = declarations.filter((value) =>
      /\d+(?:\.\d+)?px/.test(value),
    );
    // These are deliberately tiny glyph/bar geometry, not component corners.
    // Keeping the exact ordered inventory means any new literal fails, even if
    // it happens to repeat an allowed 1–4px value.
    expect(rawNumeric).toEqual([
      "4px",
      "2px",
      "3px",
      "1px",
      "1px",
      "2px",
      "4px",
      "var(--radius-pill) 2px 2px var(--radius-pill)",
      "2px var(--radius-pill) var(--radius-pill) 2px",
      "2px",
    ]);
    expect(styles).toMatch(
      /html\.platform-linux \.app\s*\{[^}]*border-radius:\s*var\(--radius-window\)/s,
    );
  });

  it("preserves semantic circles, pills and joined edges through tokens", () => {
    expect(styles).toContain("border-radius: var(--radius-round)");
    expect(styles).toContain("border-radius: var(--radius-pill)");
    expect(styles).toContain("border-radius: var(--radius-attached)");
    expect(styles).not.toMatch(/border-radius:\s*(?:50%|999px|0);/);
  });

  it("uses the same surface and control curves across primary families", () => {
    for (const selector of [
      ".dialog",
      ".cwd-menu",
      ".session-menu",
      ".search-box",
      ".ws-menu",
      ".plugin-add-menu",
      ".plugin-row-menu",
      ".plugin-installed-strip",
      ".plugin-capability-row",
      ".plugin-server-row",
      ".plugin-marketplace-row",
      ".app-sidebar .profile-menu",
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(styles).toMatch(
        new RegExp(
          `${escaped}\\s*\\{[^}]*border-radius:\\s*var\\(--radius-surface\\)`,
          "s",
        ),
      );
    }

    for (const selector of [
      ".app-sidebar .side-primary-item,",
      ".app-sidebar .project-toggle",
      ".app-sidebar .profile-trigger",
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      expect(styles).toMatch(
        new RegExp(
          `${escaped}[^}]*border-radius:\\s*var\\(--radius-control\\)`,
          "s",
        ),
      );
    }

    // Session selections span the sidebar edge to edge as rectangular rows.
    expect(styles).toMatch(
      /\.app-sidebar \.session-item\s*\{[^}]*border-radius:\s*var\(--radius-attached\)/s,
    );
  });
});
